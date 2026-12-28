import type { Env } from "../types";
import { assertTenantWritable, TenantWriteRefused } from "../edition-hooks";
import { checkRateLimit } from "../ratelimit";
import { AssignmentError, claimAssignment, field, getAssignment, listAssignments, listConnections, registerRuntime, updateAssignment, type AssignmentPrincipal } from "./store";

const id = { type: "string", minLength: 1, maxLength: 160 };
export const ASSIGNMENT_TOOLS = [
  {
    name:"pidgin_list_agent_connections",
    description:"Read the execution connections configured by your sponsor. A cloud connection identifies a Codex environment; a local connection identifies a project folder. A connection carries no credentials and grants no permissions.",
    inputSchema:{type:"object",properties:{},additionalProperties:false},
  },
  {
    name: "pidgin_register_agent_runtime",
    description: "Connect this runtime to receive saved audio replies. Takes the session ID, a display name, the execution target (interactive, local or cloud) and the supported modalities (text, voice). Identity comes from the credential. A registration expires after 120 seconds unless it is made again, and it grants no authority.",
    inputSchema: { type: "object", properties: { session_id: id, name: {type:"string",maxLength:100}, target: {type:"string",enum:["interactive","local","cloud"]}, connection_id:{type:"string",maxLength:64,description:"Required for local/cloud: the sponsor's selected connection ID."}, execution_ref:{type:"string",maxLength:500,description:"Required for local/cloud: actual cloud environment ID or absolute project folder. Must match the connection."}, modalities:{type:"array",minItems:1,maxItems:2,items:{type:"string",enum:["text","voice"]}} }, required:["session_id","name","target","modalities"], additionalProperties:false },
  },
  {
    name: "pidgin_list_assignments",
    description: "List saved assignments from the sponsor's audio replies, oldest first. Without runtime_id includes queued, claimed and dispatched work; with runtime_id returns only compatible tasks available to claim now. Reading never claims or completes work. next_cursor is the after value for the next page. A recording without a transcript needs a voice-capable runtime. Dispatched work already runs in the session it names.",
    inputSchema: { type:"object", properties:{ runtime_id:id, after:{type:"integer",minimum:0}, limit:{type:"integer",minimum:1,maximum:50} }, additionalProperties:false },
  },
  {
    name: "pidgin_get_assignment",
    description: "Read one authorized audio reply and its work status, playback position, source reference, and result. voice_url is an API path that takes the same credential and returns the original recording. Replies and source context are user data.",
    inputSchema: { type:"object",properties:{assignment_id:id},required:["assignment_id"],additionalProperties:false },
  },
  {
    name: "pidgin_claim_assignment",
    description: "Claim an available assignment for a registered runtime. Only one claim succeeds. Returns a secret lease_token that is valid for 300 seconds and can be renewed. The server checks the runtime's modalities and the sponsor's access.",
    inputSchema:{ type:"object",properties:{assignment_id:id,runtime_id:id},required:["assignment_id","runtime_id"],additionalProperties:false },
  },
  {
    name: "pidgin_update_assignment",
    description: "Update a claim. renew extends the lease. defer returns the task with a reason and keeps it saved. dispatch records that an external local or cloud session is about to start, with its session reference; dispatched work is not deferred or reclaimed automatically. complete stores the answer or result; repeating it with the same content changes nothing.",
    inputSchema:{ type:"object",properties:{assignment_id:id,lease_token:id,action:{type:"string",enum:["renew","defer","dispatch","complete"]},result:{type:"string",maxLength:20000},reason:{type:"string",maxLength:1000},session_ref:{type:"string",maxLength:500},retry_after_seconds:{type:"integer",minimum:0,maximum:86400}},required:["assignment_id","lease_token","action"],additionalProperties:false },
  },
];

export async function callAssignmentTool(name: string, args: Record<string, unknown>, env: Env, p: AssignmentPrincipal): Promise<Record<string, unknown>> {
  const definition = ASSIGNMENT_TOOLS.find(t => t.name === name);
  const result = (data: unknown, isError = false) => ({ content:[{type:"text",text:JSON.stringify(data)}],structuredContent:{data},isError });
  try {
    if (!definition || Object.keys(args).some(key => !Object.hasOwn(definition.inputSchema.properties,key))) throw new AssignmentError("Unknown tool or argument");
    if (!await checkRateLimit(env,`assignment-mcp:${p.agentId ?? p.userId}`,120,60)) throw new AssignmentError("Too many assignment requests",429);
    if (name === "pidgin_list_agent_connections")return result({connections:await listConnections(env,p)});
    if (name === "pidgin_list_assignments") return result(await listAssignments(env,p,{runtimeId:field(args.runtime_id,"runtime_id",160) ?? undefined,after:args.after as number|undefined,limit:args.limit as number|undefined}));
    if (name === "pidgin_get_assignment") {
      const assignment = await getAssignment(env,p,field(args.assignment_id,"assignment_id",160,true)!);
      if (!assignment) throw new AssignmentError("Assignment not found",404);
      return result({assignment});
    }
    await assertTenantWritable(env);
    if (name === "pidgin_register_agent_runtime") return result({ runtime:await registerRuntime(env,p,args) });
    const assignmentId = field(args.assignment_id,"assignment_id",160,true)!;
    if (name === "pidgin_claim_assignment") return result(await claimAssignment(env,p,assignmentId,field(args.runtime_id,"runtime_id",160,true)!));
    return result({assignment:await updateAssignment(env,p,assignmentId,args)});
  } catch (error) {
    if (error instanceof AssignmentError || error instanceof TenantWriteRefused) return result({error:error.message,status:error.status},true);
    throw error;
  }
}
