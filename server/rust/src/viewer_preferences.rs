//! What each viewer chose for the pages they open, such as "do not autoplay". Stored in D1.

use crate::js;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;
use worker::D1Database;

/// Every known preference is on or off.
pub type Preferences = BTreeMap<String, bool>;

const MAX_PATCH_KEYS: usize = 16;

/// How one preference is defaulted and exposed to artifact frames.
struct Spec {
    name: &'static str,
    default: bool,
    /// Whether artifact frames may read it.
    frame: bool,
}

/// The preferences the server knows. A name not listed here is refused and never read back.
const KNOWN: [Spec; 1] = [Spec {
    name: "autoplay.disabled",
    default: false,
    frame: true,
}];

#[derive(Deserialize)]
struct Row {
    name: String,
    value: String,
}

/// The answer to a preference patch: the accepted patch, or why it was refused.
#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Validated {
    Accepted { ok: bool, patch: Preferences },
    Refused { ok: bool, error: String },
}

#[wasm_bindgen(js_name = defaultViewerPreferences)]
pub fn default_viewer_preferences_js() -> Result<JsValue, JsError> {
    js::to_js(&defaults())
}

/// Names of the preferences that artifact frames may read.
#[wasm_bindgen(js_name = framePreferenceNames)]
pub fn frame_preference_names() -> Vec<String> {
    KNOWN
        .iter()
        .filter(|spec| spec.frame)
        .map(|spec| spec.name.to_string())
        .collect()
}

#[wasm_bindgen(js_name = validateViewerPreferencePatch)]
pub fn validate_patch_js(input: JsValue) -> Result<JsValue, JsError> {
    // Input that is not plain JSON is refused like any other value that is not an object.
    let input = js::from_js(input).unwrap_or(serde_json::Value::Null);
    js::to_js(&match validate_patch(&input) {
        Ok(patch) => Validated::Accepted { ok: true, patch },
        Err(error) => Validated::Refused { ok: false, error },
    })
}

#[wasm_bindgen(js_name = getViewerPreferences)]
pub async fn get_viewer_preferences(db: JsValue, user_id: String) -> Result<JsValue, JsError> {
    js::to_js(&load(&db.unchecked_into(), &user_id).await)
}

/// Stores each preference in the patch and returns the viewer's preferences afterwards.
#[wasm_bindgen(js_name = setViewerPreferences)]
pub async fn set_viewer_preferences(
    db: JsValue,
    user_id: String,
    patch: JsValue,
) -> Result<JsValue, js::Failure> {
    let db = db.unchecked_into();
    save(&db, &user_id, js::from_js(patch)?).await?;
    Ok(js::to_js(&load(&db, &user_id).await)?)
}

/// The preferences a viewer has when they have set none.
fn defaults() -> Preferences {
    KNOWN
        .iter()
        .map(|spec| (spec.name.to_string(), spec.default))
        .collect()
}

fn is_known(name: &str) -> bool {
    KNOWN.iter().any(|spec| spec.name == name)
}

/// Checks a client's patch. Only known names with an on or off value pass.
pub fn validate_patch(input: &serde_json::Value) -> Result<Preferences, String> {
    let input = input.as_object().ok_or("preferences must be an object")?;
    if input.is_empty() {
        return Err("no preferences given".to_string());
    }
    if input.len() > MAX_PATCH_KEYS {
        return Err("too many preferences".to_string());
    }
    input
        .iter()
        .map(|(name, value)| {
            if !is_known(name) {
                return Err(format!("unknown preference: {name}"));
            }
            let value = value
                .as_bool()
                .ok_or_else(|| format!("invalid value for {name}"))?;
            Ok((name.clone(), value))
        })
        .collect()
}

/// The defaults overlaid with the stored values that are still known.
async fn load(db: &D1Database, user_id: &str) -> Preferences {
    let mut preferences = defaults();
    // The table is missing until the migration runs; the defaults still apply.
    let rows = stored(db, user_id).await.unwrap_or_default();
    for Row { name, value } in rows {
        if let (true, Ok(value)) = (is_known(&name), serde_json::from_str(&value)) {
            preferences.insert(name, value);
        }
    }
    preferences
}

async fn stored(db: &D1Database, user_id: &str) -> worker::Result<Vec<Row>> {
    db.prepare("SELECT name, value FROM viewer_preferences WHERE user_id = ?")
        .bind(&[user_id.into()])?
        .all()
        .await?
        .results()
}

async fn save(db: &D1Database, user_id: &str, patch: Preferences) -> worker::Result<()> {
    let statement = db.prepare(
        "INSERT INTO viewer_preferences (user_id, name, value, updated_at) VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    );
    let writes = patch
        .into_iter()
        .map(|(name, value)| {
            statement
                .clone()
                .bind(&[user_id.into(), name.into(), value.to_string().into()])
        })
        .collect::<worker::Result<Vec<_>>>()?;
    if !writes.is_empty() {
        db.batch(writes).await?;
    }
    Ok(())
}
