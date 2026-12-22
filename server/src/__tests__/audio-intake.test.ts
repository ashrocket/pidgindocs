import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../core/types";
import { renderAudio } from "../core/audio/web";
import { audioLibraryPage } from "../core/audio/page";
import { intakeCatalogs } from "../core/audio/intake-i18n";

const env = {...bindings,WORKER_URL:"https://example.test",ENTRA_ONLY:"false"} as unknown as Env & {TEST_MIGRATIONS:D1Migration[]};
beforeAll(async()=>applyD1Migrations(env.DB,env.TEST_MIGRATIONS));

describe("shared audio intake",()=>{
  it("stores the same complete label set in every supported language",()=>{
    for(const catalog of Object.values(intakeCatalogs)) {
      expect(Object.keys(catalog)).toEqual(Object.keys(intakeCatalogs.en));
      expect(Object.values(catalog).every(value=>typeof value==='string'&&value.length>0)).toBe(true);
    }
  });
  it("renders private intake with the authenticated owner's base path and chosen locale",async()=>{
    const userId=crypto.randomUUID(),email=userId+'@example.test',session=crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users(id,email,status) VALUES(?,?,'active')").bind(userId,email).run();
    await env.SESSIONS.put('session:'+session,email);
    const response=await renderAudio(new Request('https://example.test/owner/audio?lang=es',{headers:{Cookie:'session='+session}}),{...env,BASE_PATH:'/owner'},'/audio');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('private');
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'nonce-");
    const html=await response.text();
    expect(html).toContain('id="audio-drop"');
    expect(html).toContain(intakeCatalogs.es['Drop audio or a document here']);
    expect(html).toContain('"base":"/owner"');
    expect(html).not.toContain('id="upload-btn"');
    expect(html).not.toContain('Title (optional)');
  });
  it("never renders a private library for an unauthenticated request",async()=>{
    const response=await renderAudio(new Request('https://example.test/audio'),env,'/audio');
    expect(await response.text()).not.toContain('id="audio-drop"');
  });
  it("keeps an uploaded title out of executable markup",async()=>{
    const title='</script><img src=x onerror=alert(1)>';
    const response=audioLibraryPage({items:[{id:'aud_test',title,kind:'upload',status:'ready',web_url:'/audio/aud_test',created_at:'2026-11-30T00:00:00Z'} as never],next_cursor:null});
    const html=await response.text();
    expect(html).not.toContain(title);
    expect(html).toContain('\\u003c/script>');
  });
});
