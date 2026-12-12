import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

// Exercise the application dispatcher and the production speech queue without
// reading local user files, starting a model or changing persistent settings.
const { outputFiles } = await build({
  stdin: { resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts", contents: `
    export { registerAppCommands, handleAppCommand } from "./appCommands";
    export { speechCommands, chatCommands, textCommands } from "./taskCommands";
    export { SpeechQueue } from "./speech/queue";
  ` },
  bundle: true, write: false, platform: "node", format: "esm",
  plugins: [{ name: "synthetic inputs", setup(b) {
    const intercept = (filter, contents) => b.onLoad({ filter }, () => ({ loader: "js", contents }));
    intercept(/runtimeLog\.ts$/, "export const redactRuntimeMessage = String");
    intercept(/appOutput\.ts$/, "export const writeOutput = () => {}");
    intercept(/[\\/]speech[\\/]client\.ts$/, "export class SpeechClient {}");
    intercept(/[\\/]speech[\\/]models\.ts$/, `
      export const getSpeechPreferences = () => ({formats:["srt"],outputRoot:"E:/out",model:"test",concurrency:0});
      export const refreshSpeechModels = () => {}, setSpeechModelInUse = () => {}, downloadSpeechModel = () => {};
    `);
    intercept(/[\\/]speech[\\/]native\.ts$/, `
      export const speechNative = {
        probe: async path => ({path, name:"test.wav",duration:60}),
        create: async (root,id,source,options) => ({folder:root+"/"+id,source,options}),
      };
    `);
    intercept(/[\\/]speech[\\/]online\.ts$/, "export const createSpeechOnline = () => {}");
    intercept(/opencc-js[\\/]/, "export const Converter = () => {}");
  }}],
});
const { handleAppCommand, registerAppCommands, chatCommands, speechCommands, textCommands, SpeechQueue } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const call = (module, action, args = {}, requestId = crypto.randomUUID()) =>
  handleAppCommand({ version: 1, operation: "formal-app", requestId, module, action, args });
const ok = async (...args) => {
  const reply = await call(...args);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.data;
};
const sent = [];
const chat = registerAppCommands("chat", chatCommands(async payload => {
  sent.push(payload);
  return payload;
}, ["local-model"]));
assert.deepEqual(await ok("chat", "status"), { ready: true, models: ["local-model"] });
const replay = crypto.randomUUID();
const message = { sessionId: "a", text: "你好", url: "ignored", apiKey: "private" };
const first = await ok("chat", "send", message, replay);
assert.deepEqual(await ok("chat", "send", message, replay), first);
assert.equal(sent.length, 1);
assert.deepEqual(Object.keys(first).sort(), ["action","messageId","sessionId","text"]);
assert.equal((await call("chat","send",{sessionId:"a",text:" "})).ok, false);
assert.equal((await call("chat","eval")).ok, false);
assert.equal((await ok("chat","result",{sessionId:"a",beforeSeq:10})).beforeSeq,10);
assert.equal((await ok("chat","workspace",{path:"D:/workspace"})).path, "D:/workspace");
assert.equal((await ok("chat","create",{workspaceId:"w"})).workspaceId, "w");
assert.equal((await ok("chat","fork",{sessionId:"a",atSeq:12})).atSeq,12);
assert.deepEqual(await ok("chat","archive",{sessionId:"a",stopActivity:true}), {action:"archive",sessionId:"a"});
assert.equal((await call("chat","answer",{sessionId:"a",callId:"q",answers:[]})).ok,false);
assert.equal((await call("chat","send",{sessionId:"a",attachments:["https://example.org/image.png"]})).ok,false);
const attachment = await ok("chat","send",{sessionId:"a",attachments:["D:/image.png","D:/notes.txt"]});
assert.deepEqual(attachment.attachments,["D:/image.png","D:/notes.txt"]);
assert.equal(attachment.text,"");
assert.equal((await call("chat","delete",{sessionId:"a"})).ok,false);
chat();

const queue = new SpeechQueue();
const speech = registerAppCommands("speech", speechCommands(queue, async (folder, page, query) => ({
  cues: [{ start: 0, end: 1, text: query }], total: 1, page, folder,
}), { toolsReady: true, error: "" }));
assert.equal((await call("speech","import",{path:"relative.wav"})).ok,false);
const { ids: [id, other] } = await ok("speech","import",{paths:["E:/record.wav","E:/other.wav"]});
assert.notEqual(id, other);
assert.equal((await call("speech","ranges",{id,ranges:[{start:0,end:66}]})).ok,false);
await ok("speech","ranges",{id,ranges:[{start:1,end:55}]});
assert.equal((await ok("speech","start",{id})).status,"queued");
await ok("speech","pause",{id});
assert.equal((await ok("speech","status",{id})).items[0].status,"paused");
assert.equal((await ok("speech","status",{id:other})).items[0].status,"ready");
await ok("speech","resume",{id});
const preview = await ok("speech","result",{id,page:1,query:"字幕",folder:"ignored"});
assert.equal(preview.folder,"E:/out/"+id);
assert.equal(preview.cues[0].text,"字幕");
speech();

const project = { folder:"test",entries:[{id:"a",src:"A",dst:"甲",meta:"private"},{id:"b",src:"B",dst:"乙"}] };
let busy=false;
const textPort = {
  project:()=>project, list:()=>[], status:()=>({busy}), busy:()=>busy,
  dirty:true, load:input=>input, run:(review, ids)=>{ assert.equal(review,false); assert.deepEqual([...ids],["b"]); busy=true; },
  pause:()=>{busy=false;}, save:()=>({folder:"test"}), export:()=>({path:"E:/out/test.txt"}),
};
const text = registerAppCommands("text",textCommands(textPort));
assert.equal((await call("text","open",{folder:"other"})).ok,false);
textPort.dirty=false;
assert.equal((await ok("text","import",{path:"E:/A.srt",sourceLang:"ja"})).sourceLang,"ja");
assert.equal((await call("text","start",{ids:["x"]})).ok,false);
await ok("text","start",{ids:["b"]});
assert.equal((await ok("text","status")).busy,true);
assert.equal((await call("text","open",{folder:"other"})).ok,false);
await ok("text","pause");
await ok("text","resume",{ids:["b"]});
await ok("text","pause");
assert.deepEqual((await ok("text","result",{offset:1,limit:1})).entries,[project.entries[1]]);
assert.equal((await ok("text","result",{})).entries[0].meta,undefined);
assert.equal((await ok("text","export")).path,"E:/out/test.txt");
text();
console.log("PASS formal-app chat, speech queue, text task dispatch and result boundaries");
