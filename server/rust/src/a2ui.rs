//! Checks A2UI (Agent-to-User Interface) v1.0 messages: https://a2ui.org/specification/v1.0-a2ui/
//!
//! `server/src/core/a2ui/protocol.ts` lists the components, functions and extensions that the page
//! can draw. This module refuses anything else with an error that tells the agent what to change.

use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use wasm_bindgen::prelude::*;
use worker::js_sys::Date;

const VERSION: &str = "1.0";
const BASIC_CATALOG_ID: &str = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const MAX_MESSAGES: usize = 20;
const MAX_STEPS: usize = 12;
const MAX_JSON_BYTES: usize = 64_000;
const MAX_COMPONENTS: usize = 200;
const MAX_ACTION_BYTES: usize = 16_000;
const MAX_DATA_MODEL_BYTES: usize = 32_000;
const MAX_USER_MESSAGE: usize = 2_000;
const MAX_REPLY: usize = 10_000;

const MESSAGE_TYPES: [&str; 3] = ["createSurface", "updateComponents", "updateDataModel"];
const COMPONENTS: [&str; 12] = [
    "Text",
    "Row",
    "Column",
    "List",
    "Card",
    "Divider",
    "Button",
    "TextField",
    "CheckBox",
    "ChoicePicker",
    "DateTimeInput",
    "Slider",
];
const FUNCTIONS: [&str; 10] = [
    "required",
    "regex",
    "length",
    "numeric",
    "email",
    "and",
    "or",
    "not",
    "formatString",
    "openUrl",
];

type Object = Map<String, Value>;
/// The text of a refusal. The TypeScript wrapper throws it as an A2uiInputError.
type Checked<T> = Result<T, String>;

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    name: String,
    component_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Surface {
    surface_id: String,
    /// Event names that a button on this surface can send, with the button's id.
    events: Vec<Event>,
    send_data_model: bool,
}

#[wasm_bindgen(js_name = checkA2uiSurface)]
pub fn check_surface_js(messages: JsValue, at: &str) -> Result<JsValue, JsValue> {
    let surface = check_surface(&js::json_text(&messages), at)?;
    Ok(js::to_js(&surface)?)
}

#[wasm_bindgen(js_name = prepareA2uiAction)]
pub fn prepare_action_js(
    action: JsValue,
    surface_id: &str,
    events: JsValue,
) -> Result<JsValue, JsValue> {
    let events: Vec<Event> = js::from_js(events)?;
    let now = String::from(Date::new_0().to_iso_string());
    let message = prepare_action(&js::json_text(&action), surface_id, &events, &now)?;
    Ok(js::to_js(&message)?)
}

#[wasm_bindgen(js_name = checkA2uiDataModel)]
pub fn check_data_model_js(data_model: JsValue) -> Result<(), JsValue> {
    let name = "\"a2ui_data_model\"";
    parse_object(&js::json_text(&data_model), name, MAX_DATA_MODEL_BYTES)?;
    Ok(())
}

#[wasm_bindgen(js_name = a2uiReplyText)]
pub fn reply_text_js(message: JsValue) -> String {
    reply_text(&serde_json::from_str(&js::json_text(&message)).unwrap_or_default())
}

/// Checks one surface's messages. All of them name the same surface, and the first one creates it.
pub fn check_surface(messages: &str, at: &str) -> Checked<Surface> {
    let parsed = parse(messages, &format!("{at}.messages"))?;
    let messages_list = parsed
        .as_array()
        .filter(|list| (1..=MAX_MESSAGES).contains(&list.len()))
        .ok_or_else(|| format!("{at}.messages must hold 1-{MAX_MESSAGES} A2UI messages"))?;
    if messages.len() > MAX_JSON_BYTES {
        return Err(format!(
            "{at}.messages must be at most {MAX_JSON_BYTES} bytes of JSON"
        ));
    }

    let mut surface = Surface {
        surface_id: String::new(),
        events: Vec::new(),
        send_data_model: false,
    };
    let mut components = Components::default();
    for (index, message) in messages_list.iter().enumerate() {
        let at = format!("{at}.messages[{index}]");
        check_message(message, index == 0, &at, &mut surface, &mut components)?;
    }
    components.check_tree(at)?;
    surface.events = components
        .0
        .iter()
        .flat_map(|(_, c)| events_of(c))
        .collect();
    Ok(surface)
}

fn check_message<'a>(
    message: &'a Value,
    first: bool,
    at: &str,
    surface: &mut Surface,
    components: &mut Components<'a>,
) -> Checked<()> {
    let message = message
        .as_object()
        .filter(|message| message.get("version").is_some_and(|v| v == VERSION))
        .ok_or_else(|| format!("{at} must be an object with \"version\": \"{VERSION}\""))?;
    let mut parts = message.iter().filter(|(key, _)| *key != "version");
    let (kind, body) = match (parts.next(), parts.next()) {
        (Some((kind, body)), None) if MESSAGE_TYPES.contains(&kind.as_str()) => (kind, body),
        _ => {
            let types = MESSAGE_TYPES.join(", ");
            return Err(format!("{at} must hold exactly one of {types}"));
        }
    };
    let creates = kind == "createSurface";
    if first && !creates {
        return Err(format!("{at} must be createSurface"));
    }
    if !first && creates {
        return Err(format!(
            "{at}: a block holds one surface, so only its first message is createSurface"
        ));
    }

    let at = format!("{at}.{kind}");
    let id = body
        .get("surfaceId")
        .and_then(Value::as_str)
        .filter(|id| is_surface_id(id))
        .ok_or_else(|| format!("{at}.surfaceId must be 1-100 letters, digits, \"-\" or \"_\""))?;
    if first {
        surface.surface_id = id.to_string();
    } else if id != surface.surface_id {
        return Err(format!(
            "{at}.surfaceId must be \"{}\", the surface this block created",
            surface.surface_id
        ));
    }

    if creates {
        surface.send_data_model = check_create_surface(body, &at)?;
        if body.get("components").is_none() {
            return Ok(());
        }
    }
    if kind == "updateDataModel" {
        return match body.get("path") {
            None => Ok(()),
            Some(Value::String(path)) if path.is_empty() || path.starts_with('/') => Ok(()),
            _ => Err(format!(
                "{at}.path must be a JSON Pointer such as \"/user/name\""
            )),
        };
    }
    let list = body
        .get("components")
        .and_then(Value::as_array)
        .filter(|list| !list.is_empty())
        .ok_or_else(|| format!("{at}.components must be a non-empty array"))?;
    for (position, raw) in list.iter().enumerate() {
        let (id, component) = check_component(raw, &format!("{at}.components[{position}]"))?;
        components.set(id, component);
    }
    Ok(())
}

/// Returns whether the surface sends its data model with each action.
fn check_create_surface(body: &Value, at: &str) -> Checked<bool> {
    if body
        .get("catalogId")
        .is_some_and(|id| id != BASIC_CATALOG_ID)
    {
        return Err(format!(
            "{at}.catalogId must be the basic catalog, {BASIC_CATALOG_ID}"
        ));
    }
    let send_data_model = match body.get("sendDataModel") {
        None => false,
        Some(Value::Bool(send)) => *send,
        _ => return Err(format!("{at}.sendDataModel must be a boolean")),
    };
    if body
        .get("dataModel")
        .is_some_and(|model| !model.is_object())
    {
        return Err(format!("{at}.dataModel must be an object"));
    }
    Ok(send_data_model)
}

/// The surface's components by id, in the order they first appear. A later one replaces an earlier one.
#[derive(Default)]
struct Components<'a>(Vec<(&'a str, &'a Object)>);

impl<'a> Components<'a> {
    fn set(&mut self, id: &'a str, component: &'a Object) {
        match self.0.iter_mut().find(|(known, _)| *known == id) {
            Some(entry) => entry.1 = component,
            None => self.0.push((id, component)),
        }
    }

    fn has(&self, id: &str) -> bool {
        self.0.iter().any(|(known, _)| *known == id)
    }

    fn check_tree(&self, at: &str) -> Checked<()> {
        if self.0.len() > MAX_COMPONENTS {
            return Err(format!(
                "{at} may define at most {MAX_COMPONENTS} components"
            ));
        }
        if !self.has("root") {
            return Err(format!(
                "{at} must define a component with \"id\": \"root\""
            ));
        }
        for (id, component) in &self.0 {
            if let Some(missing) = child_ids(component).find(|child| !self.has(child)) {
                return Err(format!(
                    "{at}: component {id} refers to missing component {missing}"
                ));
            }
        }
        Ok(())
    }
}

fn child_ids(component: &Object) -> impl Iterator<Item = &str> {
    let children = component.get("children");
    let list = children.and_then(Value::as_array).into_iter().flatten();
    component
        .get("child")
        .into_iter()
        .chain(list)
        .chain(children.and_then(|template| template.get("componentId")))
        .filter_map(Value::as_str)
}

fn check_component<'a>(raw: &'a Value, at: &str) -> Checked<(&'a str, &'a Object)> {
    let component = raw
        .as_object()
        .ok_or_else(|| format!("{at} must be an object"))?;
    let id = component
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| is_component_id(id))
        .ok_or_else(|| format!("{at}.id must be an identifier such as \"email_field\""))?;
    let kind = component.get("component");
    if !is_one_of(kind, &COMPONENTS) {
        return Err(format!(
            "{at} ({id}) uses unsupported component {}; supported: {}",
            shown(kind),
            COMPONENTS.join(", ")
        ));
    }
    if component
        .get("@catalogId")
        .is_some_and(|catalog| catalog != BASIC_CATALOG_ID)
    {
        return Err(format!("{at} ({id}) must use the basic catalog"));
    }
    if component.get("action").is_some_and(|a| !is_action(a)) {
        return Err(format!(
            "{at} ({id}).action must be {{\"event\":{{\"name\":...}}}} or an openUrl functionCall"
        ));
    }
    if let Some(extensions) = extensions_of(component) {
        check_extensions(
            extensions,
            &format!("{at} ({id})[\"@metadata\"].extensions"),
        )?;
    }
    check_functions(raw, at)?;
    Ok((id, component))
}

/// The component's `@metadata.extensions`.
fn extensions_of(component: &Object) -> Option<&Object> {
    component.get("@metadata")?.get("extensions")?.as_object()
}

fn check_extensions(extensions: &Object, at: &str) -> Checked<()> {
    if let Some(lines) = extensions.get("max_lines")
        && !lines
            .as_f64()
            .is_some_and(|n| n.fract() == 0.0 && (1.0..=50.0).contains(&n))
    {
        return Err(format!(
            "{at}.max_lines must be a whole number from 1 to 50"
        ));
    }
    if let Some(details) = extensions.get("option_details") {
        let details = details.as_object().ok_or_else(|| {
            format!("{at}.option_details must be an object keyed by option value")
        })?;
        for (option, detail) in details {
            let valid = detail.is_object()
                && detail.get("description").is_none_or(Value::is_string)
                && detail.get("recommended").is_none_or(Value::is_boolean);
            if !valid {
                return Err(format!(
                    "{at}.option_details[\"{option}\"] must be {{\"description\": string, \"recommended\": boolean}}"
                ));
            }
        }
    }
    if extensions
        .get("close_action")
        .is_some_and(|a| !is_action(a))
    {
        return Err(format!(
            "{at}.close_action must be {{\"event\":{{\"name\":...}}}} or an openUrl functionCall"
        ));
    }
    let steps = extensions.get("steps");
    if let Some(steps) = steps {
        let steps = steps
            .as_array()
            .filter(|steps| (2..=MAX_STEPS).contains(&steps.len()))
            .ok_or_else(|| format!("{at}.steps must be a list of 2 to {MAX_STEPS} steps"))?;
        for (index, step) in steps.iter().enumerate() {
            if !is_named(step.get("title")) || !step.get("description").is_none_or(Value::is_string)
            {
                return Err(format!(
                    "{at}.steps[{index}] must be {{\"title\": string, \"description\": string}}"
                ));
            }
        }
    }
    if let Some(done) = extensions.get("done_action")
        && (steps.is_none() || !is_action(done))
    {
        return Err(format!(
            "{at}.done_action needs steps and must be {{\"event\":{{\"name\":...}}}} or an openUrl functionCall"
        ));
    }
    Ok(())
}

/// Checks that every `@call` in a value names a function that the page has.
fn check_functions(value: &Value, at: &str) -> Checked<()> {
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                check_functions(item, &format!("{at}[{index}]"))?;
            }
        }
        Value::Object(object) => {
            if let Some(name) = object.get("@call") {
                if !is_one_of(Some(name), &FUNCTIONS) {
                    return Err(format!(
                        "{at} calls unsupported function {}; supported: {}",
                        js::stringify(name),
                        FUNCTIONS.join(", ")
                    ));
                }
                if object.get("args").is_some_and(|args| !args.is_object()) {
                    return Err(format!("{at}.args must be an object"));
                }
            }
            for (key, item) in object {
                check_functions(item, &format!("{at}.{key}"))?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// A Button's action, then a Card's close button and a step card's Done button.
fn events_of(component: &Object) -> Vec<Event> {
    let extension = |name: &str| extensions_of(component)?.get(name);
    [
        component.get("action"),
        extension("close_action"),
        extension("done_action"),
    ]
    .into_iter()
    .filter_map(|action| {
        Some(Event {
            name: action?.get("event")?.get("name")?.as_str()?.to_string(),
            component_id: component.get("id")?.as_str()?.to_string(),
        })
    })
    .collect()
}

/// Checks an action that the page sends for a stored surface, and returns the A2UI
/// renderer-to-agent message to save. The time is the server's.
pub fn prepare_action(
    action: &str,
    surface_id: &str,
    events: &[Event],
    timestamp: &str,
) -> Checked<Value> {
    let action = parse_object(action, "\"a2ui_action\"", MAX_ACTION_BYTES)?;
    let text = |key: &str| action.get(key).and_then(Value::as_str);
    let event = events
        .iter()
        .find(|event| {
            text("name") == Some(&event.name)
                && text("sourceComponentId") == Some(&event.component_id)
        })
        .ok_or("this action is not defined on the surface")?;
    let context = match action.get("context") {
        None => json!({}),
        Some(context @ Value::Object(_)) => context.clone(),
        _ => return Err("\"a2ui_action.context\" must be an object".to_string()),
    };
    let user_message = action.get("userMessage");
    if user_message.is_some_and(|message| {
        message
            .as_str()
            .is_none_or(|text| js::length(text) > MAX_USER_MESSAGE)
    }) {
        return Err(format!(
            "\"a2ui_action.userMessage\" must be a string of at most {MAX_USER_MESSAGE} characters"
        ));
    }
    let mut message = json!({
        "name": event.name,
        "surfaceId": surface_id,
        "sourceComponentId": event.component_id,
        "timestamp": timestamp,
        "context": context,
    });
    if let Some(text) = user_message.filter(|text| *text != "") {
        message["userMessage"] = text.clone();
    }
    Ok(json!({ "version": VERSION, "action": message }))
}

/// Plain text for the saved reply, so every reader of the reply sees the answer.
pub fn reply_text(message: &Value) -> String {
    let action = &message["action"];
    if let Some(text) = action["userMessage"]
        .as_str()
        .filter(|text| !text.is_empty())
    {
        return text.to_string();
    }
    let mut reply = action["name"].as_str().unwrap_or_default().to_string();
    for (key, value) in action["context"].as_object().into_iter().flatten() {
        reply += &format!(
            "\n{key}: {}",
            value
                .as_str()
                .map_or_else(|| js::stringify(value), str::to_string)
        );
    }
    js::clip(&reply, MAX_REPLY).to_string()
}

fn parse(json: &str, name: &str) -> Checked<Value> {
    serde_json::from_str(json).map_err(|_| format!("{name} has too many nested levels"))
}

fn parse_object(json: &str, name: &str, max_bytes: usize) -> Checked<Object> {
    let Value::Object(object) = parse(json, name)? else {
        return Err(format!("{name} must be an object"));
    };
    if json.len() > max_bytes {
        return Err(format!("{name} must be at most {max_bytes} bytes of JSON"));
    }
    Ok(object)
}

/// An event with a name, or a call to openUrl.
fn is_action(action: &Value) -> bool {
    let named_event = action
        .get("event")
        .is_some_and(|event| is_named(event.get("name")));
    let opens_url = action
        .get("functionCall")
        .and_then(|call| call.get("@call"))
        .is_some_and(|name| name == "openUrl");
    named_event || opens_url
}

fn is_named(name: Option<&Value>) -> bool {
    name.and_then(Value::as_str)
        .is_some_and(|name| !js::trim(name).is_empty())
}

fn is_one_of(value: Option<&Value>, known: &[&str]) -> bool {
    value
        .and_then(Value::as_str)
        .is_some_and(|value| known.contains(&value))
}

fn shown(value: Option<&Value>) -> String {
    value.map_or_else(|| "undefined".to_string(), js::stringify)
}

fn is_surface_id(id: &str) -> bool {
    (1..=100).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// A Unicode identifier (UAX #31), as the specification requires.
fn is_component_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars
        .next()
        .is_some_and(|c| c == '_' || unicode_ident::is_xid_start(c))
        && chars.all(unicode_ident::is_xid_continue)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_deep_nesting_without_running_out_of_stack() {
        let deep = "[".repeat(50_000) + &"]".repeat(50_000);
        let error = check_surface(&deep, "blocks[0]").unwrap_err();
        assert_eq!(error, "blocks[0].messages has too many nested levels");
    }

    #[test]
    fn a_reply_lists_the_answers() {
        let message = json!({ "action": { "name": "book", "context": { "city": "Oslo", "big": 1e21, "days": [1, 2.5] } } });
        assert_eq!(
            reply_text(&message),
            "book\ncity: Oslo\nbig: 1e+21\ndays: [1,2.5]"
        );
    }
}
