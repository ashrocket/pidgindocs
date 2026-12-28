import { translationLanguages, type Language } from "../translation-languages";
import { basePath } from "../base-path";
import { withAppShell } from "../web/app-shell";
import { editionLoginPage, editionShell } from "../edition-hooks";
import { resolveCallerUserId } from "../middleware";
import type { Env } from "../types";
import { lookupAudio } from "./service";
import { listAudioItems, isValidAudioId } from "./store";
import { audioLibraryPage } from "./page";

/** Self-hosted fallback; managed editions may provide their own audio library. */
export async function renderAudio(request: Request, env: Env, path: string): Promise<Response> {
  const userId = await resolveCallerUserId(request,env);
  if (!userId) return editionLoginPage(env);
  const page = await listAudioItems(env,userId,{limit:50});
  let focus = "";
  if (path !== "/audio") {
    try { focus = decodeURIComponent(path.slice(7)); } catch { return new Response("Not found",{status:404}); }
    const found = isValidAudioId(focus) ? await lookupAudio(env,userId,focus,false) : null;
    if (!found) return new Response("Not found",{status:404});
    if (!page.items.some(i=>i.id===focus)) page.items.unshift(found.item);
  }
  const requested=new URL(request.url).searchParams.get("lang")??request.headers.get("Accept-Language")?.split(",")[0]?.split("-")[0]??"en";
  const language=translationLanguages(env).includes(requested as Language)?requested as Language:"en";
  const base=basePath(env);
  return withAppShell(audioLibraryPage(page,{language,base,userId}),editionShell(env,{base}),{base,activeMenu:"audio"});
}
