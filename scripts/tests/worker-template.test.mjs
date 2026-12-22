import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {test,after} from 'node:test';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pidgindocs-template-'));
fs.cpSync(path.join(root,'server'),directory,{recursive:true,filter:file=>!file.split(path.sep).some(part=>['node_modules','.wrangler'].includes(part))});
execFileSync('git',['init','--quiet',directory]);
after(()=>fs.rmSync(directory,{recursive:true,force:true}));
test('standalone template ignores local secrets and generated state',()=>{
  const names=['.dev.vars','.dev.vars.production','.env','.env.local','.wrangler/state.json','node_modules/example/index.js'];
  for(const name of names){fs.mkdirSync(path.dirname(path.join(directory,name)),{recursive:true});fs.writeFileSync(path.join(directory,name),'synthetic');}
  const ignored=execFileSync('git',['check-ignore','--stdin'],{cwd:directory,input:names.join('\n')+'\n',encoding:'utf8'}).trim().split('\n');
  assert.deepEqual(ignored,names);
});
test('deployment variables are not also inferred as template secrets',()=>{
  const vars=fs.readFileSync(path.join(directory,'wrangler.toml'),'utf8').split('[vars]')[1].split(/\n\[/)[0];
  const names=[...vars.matchAll(/^([A-Z][A-Z_]+)\s*=/gm)].map(match=>match[1]);
  const secrets=[...fs.readFileSync(path.join(directory,'.dev.vars.example'),'utf8').matchAll(/^([A-Z][A-Z_]+)=/gm)].map(match=>match[1]);
  assert.deepEqual(names.filter(name=>secrets.includes(name)),[]);
});
test('standalone license notice links resolve',()=>{
  const text=fs.readFileSync(path.join(directory,'THIRD_PARTY_NOTICES.md'),'utf8');
  const links=[...text.matchAll(/\]\(([^)]+)\)/g)].map(match=>match[1]).filter(link=>!link.startsWith('https:'));
  for(const link of links)assert.ok(fs.existsSync(path.join(directory,link)),link);
});
