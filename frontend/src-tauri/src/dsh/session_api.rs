//! A single local API peer per embedded DSH workbench. Use its public session
//! controller without exposing the Web login URL or an arbitrary RPC endpoint.
use super::{DshProcesses, LocalModel};
use reqwest::{Client, header};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, path::{Path, PathBuf}, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, Url};

pub(super) type Peer = Arc<tauri::async_runtime::Mutex<Option<Connection>>>;
pub(super) struct Connection {
    http: Client,
    cookie: header::HeaderValue,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Request {
    List { offset: Option<usize>, limit: Option<usize> },
    Create { workspace_id: Option<String> },
    Workspace { path: PathBuf },
    Fork { session_id: String, at_seq: Option<u64> },
    Archive { session_id: String },
    Unarchive { session_id: String },
    Pin { session_id: String },
    Unpin { session_id: String },
    Questions { session_id: String },
    Answer { session_id: String, call_id: String, answers: Vec<Answer> },
    Status { session_id: String },
    Rename { session_id: String, title: String },
    SelectModel { session_id: String, model: String },
    Send { session_id: String, text: String, message_id: String, #[serde(default)] attachments: Vec<PathBuf> },
    Cancel { session_id: String },
    Result { session_id: String, before_seq: Option<u64>, through_seq: Option<u64>, limit: Option<u32> },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    id: String,
    selected: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom: Option<String>,
}

fn local_path(path: &Path) -> bool {
    let text = path.to_string_lossy();
    path.is_absolute() && !text.starts_with(r"\\") && !text.starts_with("//")
}

fn questions(value: &Value) -> Vec<Value> {
    value["values"]["userQuestions"]["active"].as_array().into_iter().flatten().filter_map(|row| {
        let items = row["questions"].as_array()?;
        // Blocking prompts belong to their Web event peer. Never accept a plan
        // decision or approval through the ordinary continued-question endpoint.
        let allowed = row["state"] == "continued" && !items.is_empty() && items.iter().all(|q| q["intent"].is_null());
        let questions: Vec<_> = items.iter().map(|q| json!({"id":q["id"], "question":q["question"],
            "multiSelect":q["multiSelect"], "options":q["options"], "header":q["header"], "detail":q["detail"]})).collect();
        Some(json!({"callId":row["callId"],"state":row["state"],"answerable":allowed,"questions":questions}))
    }).collect()
}

fn verify_answers(value: &Value, call_id: &str, answers: &[Answer]) -> Result<(), String> {
    let item = questions(value).into_iter().find(|q| q["callId"] == call_id && q["answerable"] == true)
        .ok_or("没有可通过接口回答的待续问题。阻塞式提问和审批请在对话工作区处理。")?;
    let questions = item["questions"].as_array().unwrap();
    if questions.len() != answers.len() { return Err("请逐项回答本次提问".into()); }
    for question in questions {
        let answer = answers.iter().find(|a| question["id"] == a.id).ok_or("问题编号不匹配")?;
        if question["multiSelect"] != true && (answer.selected.len() > 1 ||
            !answer.selected.is_empty() && answer.custom.as_deref().is_some_and(|s| !s.trim().is_empty())) {
            return Err("单选题只能选择一项或填写自定义回答".into());
        }
        if !answer.selected.iter().all(|label| question["options"].as_array().is_some_and(|choices|
            choices.iter().any(|choice| choice["label"] == *label))) {
            return Err("回答中的选项不属于本次提问".into());
        }
    }
    Ok(())
}

impl Request {
    fn endpoint(&self, models: &[LocalModel]) -> Result<(&'static str, Value), String> {
        let (method, request) = match self {
            Self::List { .. } => return Ok(("session/list", json!({"_request": {}}))),
            Self::Create { workspace_id } => ("session/create", match workspace_id {
                Some(id) => json!({"workspaceId":id}), None => json!({}),
            }),
            Self::Workspace { path } => {
                if !local_path(path) { return Err("工作区需要本机绝对路径".into()); }
                ("workspace/create", json!({"path":path}))
            }
            Self::Fork { session_id, at_seq } => {
                let mut data = json!({"sessionId":session_id});
                if let Some(seq) = at_seq { data["atSeq"] = json!(seq); }
                ("session/fork", data)
            }
            Self::Archive { session_id } => ("workspace/archiveSession", json!({"sessionId":session_id})),
            Self::Unarchive { session_id } => ("workspace/unarchiveSession", json!({"sessionId":session_id})),
            Self::Pin { session_id } => ("workspace/pinSession", json!({"sessionId":session_id})),
            Self::Unpin { session_id } => ("workspace/unpinSession", json!({"sessionId":session_id})),
            Self::Questions { session_id } => ("session/projections", json!({"sessionId":session_id})),
            Self::Answer { session_id, call_id, answers } => {
                if call_id.is_empty() || answers.is_empty() || answers.iter().any(|a| a.id.is_empty() ||
                    a.selected.iter().any(|item| item.trim().is_empty()) ||
                    (a.selected.is_empty() && a.custom.as_deref().unwrap_or("").trim().is_empty())) {
                    return Err("请显式提供每个问题的回答".into());
                }
                return Ok(("userQuestions/answer", json!({"agentId":session_id,"callId":call_id,"answer":{"answers":answers}})));
            }
            Self::Status { session_id } => ("session/state", json!({"sessionId":session_id})),
            Self::Rename { session_id, title } => {
                if title.trim().is_empty() { return Err("标题不能为空".into()); }
                ("session/rename", json!({"sessionId":session_id,"title":title}))
            }
            Self::SelectModel { session_id, model } => {
                let index = models.iter().position(|item| &item.model == model).ok_or("模型不在本地对话列表中")?;
                ("session/selectModel", json!({"sessionId":session_id,"model":model,"provider":format!("llmchat-local-{index}")}))
            }
            Self::Send { session_id, text, message_id, attachments } => {
                if (text.trim().is_empty() && attachments.is_empty()) || message_id.trim().is_empty() {
                    return Err("请提供消息编号和正文或附件".into());
                }
                if !attachments.iter().all(|path| local_path(path)) { return Err("附件需要本机绝对路径".into()); }
                let content = if text.trim().is_empty() { json!([]) } else { json!([{"type":"text","text":text}]) };
                ("session/prompt", json!({"sessionId":session_id,"requestId":message_id,"mode":"queue","content":content}))
            }
            Self::Cancel { session_id } => ("session/cancel", json!({"sessionId":session_id})),
            Self::Result { session_id, before_seq, through_seq, limit } => {
                let mut data = json!({"address":{"kind":"session","sessionId":session_id},"maxMessages":limit.unwrap_or(24).clamp(1,100)});
                if let Some(seq) = before_seq { data["beforeSeq"] = json!(seq); }
                if let Some(seq) = through_seq { data["throughSeq"] = json!(seq); }
                ("session/events", data)
            }
        };
        Ok((method, json!({"request":request})))
    }

    fn result(&self, value: &Value) -> Result<Value, String> {
        Ok(match self {
            Self::List { offset, limit } => {
                let rows = value["items"].as_array().ok_or("会话列表格式无效")?;
                let items: Vec<_> = rows.iter().skip(offset.unwrap_or(0)).take(limit.unwrap_or(50).clamp(1,200))
                    .map(|r| json!({"sessionId":r["sessionId"], "running":r["running"],"updatedAt":r["updatedAt"],
                        "blank":r["blank"],"cwd":r["cwd"],"title":r["projections"]["values"]["title"].as_str()})).collect();
                json!({"items":items, "total":rows.len()})
            }
            Self::Status { session_id } => json!({"sessionId":session_id,"active":value["active"],"running":value["running"],
                "pendingInput":value["pendingInput"], "requiresWorkbench":value["pendingInput"].as_array().is_some_and(|v| !v.is_empty()),
                "queued":value["queue"].as_array().map_or(0,Vec::len), "cursor":value["cursor"]}),
            Self::Result { session_id, .. } => {
                let rows = value["records"].as_array().ok_or("会话记录格式无效")?;
                let messages: Vec<_> = rows.iter().filter_map(|record| {
                    let event = &record["event"];
                    let (role, message) = match event["type"].as_str()? {
                        // Runtime and time reminders also use user/message envelopes.
                        "user/message" if event["data"]["source"]["kind"] == "user" => ("user", &event["data"]),
                        "assistant/message" => ("assistant", &event["data"]["message"]),
                        _ => return None,
                    };
                    let text: String = message["content"].as_array()?.iter().filter(|part| part["type"] == "text")
                        .filter_map(|part| part["text"].as_str()).collect();
                    let attachments: Vec<_> = message["content"].as_array()?.iter()
                        .filter(|part| matches!(part["type"].as_str(),Some("file" | "image")))
                        .map(|part| json!({"type":part["type"], "name":part["attachment"]["name"],
                            "mediaType":part["attachment"]["mediaType"], "bytes":part["attachment"]["bytes"]})).collect();
                    if text.is_empty() && attachments.is_empty() { return None; }
                    let mut item = json!({"seq":event["seq"], "role":role, "text":text});
                    if !attachments.is_empty() { item["attachments"] = json!(attachments); }
                    if let Some(id) = message["source"]["rpcId"].as_str() { item["messageId"] = json!(id); }
                    Some(item)
                }).collect();
                json!({"sessionId":session_id, "messages":messages, "throughSeq":value["cursor"], "hasMore":value["hasMore"],
                    "beforeSeq":rows.first().and_then(|record| record["event"]["seq"].as_u64())})
            }
            Self::Create { .. } | Self::Fork { .. } => json!({"sessionId":value["sessionId"].as_str().ok_or("未返回会话编号")?}),
            Self::Workspace { .. } => {
                let row = &value["workspace"];
                json!({"created":value["created"],"workspaceId":row["workspaceId"],"path":row["path"],
                    "title":row["title"], "sessionIds":row["sessionIds"]})
            }
            Self::Archive { .. } | Self::Unarchive { .. } => json!({"archivedSessionIds":value["archivedSessionIds"]}),
            Self::Pin { .. } | Self::Unpin { .. } => json!({"pinnedSessionIds":value["pinnedSessionIds"]}),
            Self::Questions { session_id } => json!({"sessionId":session_id,"items":questions(value)}),
            Self::Answer { .. } => json!({"accepted":value.as_bool().unwrap_or(false)}),
            Self::SelectModel { .. } => json!({"model":value["selected"]["model"]}),
            Self::Rename { .. } => json!({"title":value["title"]}),
            Self::Send { message_id, .. } => json!({"accepted":value["accepted"], "messageId":message_id}),
            Self::Cancel { .. } => json!({"accepted":value["accepted"]}),
        })
    }
}

impl Connection {
    async fn connect(mut entry: Url) -> Result<Self, String> {
        let http = Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15)).build().map_err(|_| "无法初始化本地会话连接")?;
        entry.set_path("/connect");
        entry.query_pairs_mut().append_pair("interactions", "none");
        let reply = http.get(entry).send().await.map_err(|_| "本地对话连接失败")?;
        if reply.status() != reqwest::StatusCode::FOUND { return Err(format!("本地对话授权失败（{}）", reply.status())); }
        let raw = reply.headers().get(header::SET_COOKIE).and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next()).ok_or("本地对话没有返回会话凭据")?;
        let mut cookie = header::HeaderValue::from_str(raw).map_err(|_| "本地会话凭据格式无效")?;
        cookie.set_sensitive(true);
        Ok(Self { http, cookie })
    }
}

pub(super) async fn command(app: AppHandle, input: Value, rpc_id: String) -> Result<Value,String> {
    let request: Request = serde_json::from_value(input).map_err(|_| "会话操作或参数无效")?;
    let (entry, peer, method, mut args) = {
        let state = app.state::<DshProcesses>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let workbench = guard.as_mut().ok_or("对话工作区未启动")?;
        if workbench.process.try_wait().map_err(|e| e.to_string())?.is_some() { return Err("对话工作区已退出".into()); }
        let (method, args) = request.endpoint(&workbench.models)?;
        (workbench.url.clone().ok_or("对话工作区正在启动")?, workbench.peer.clone(), method, args)
    };
    let mut connection = peer.lock().await;
    if connection.is_none() { *connection = Some(Connection::connect(entry.clone()).await?); }
    if let Request::Send { session_id, attachments, .. } = &request {
        for path in attachments {
            let receipt = upload(&mut connection, &entry, session_id, path.clone()).await?;
            args["request"]["content"].as_array_mut().unwrap().push(json!({"type":"file","receiptId":receipt}));
        }
    }
    if let Request::Answer { session_id, call_id, answers } = &request {
        let state = rpc(&mut connection, &entry, "session/projections", json!({"request":{"sessionId":session_id}}),
            &format!("{rpc_id}-questions")).await?;
        verify_answers(&state, call_id, answers)?;
    }
    let value = rpc(&mut connection, &entry, method, args, &rpc_id).await?;
    request.result(&value)
}

async fn upload(connection: &mut Option<Connection>, entry: &Url, session: &str, path: PathBuf) -> Result<String, String> {
    let name = path.file_name().and_then(|name| name.to_str()).ok_or("附件文件名无效")?;
    let mut url = entry.join("/api/session/uploadFileBinary").map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("sessionId", session).append_pair("name", name);
    let media = match path.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => Some("image/png"), "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"), "webp" => Some("image/webp"), _ => None,
    };
    if let Some(media) = media { url.query_pairs_mut().append_pair("mediaType", media); }
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        const LIMIT: u64 = 50 * 1024 * 1024;
        let file = std::fs::File::open(path).map_err(|e| format!("附件读取失败：{e}"))?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() { return Err("附件必须是普通文件".into()); }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > LIMIT { return Err("单个接口附件不能超过 50 MiB".into()); }
        Ok(bytes)
    }).await.map_err(|e| e.to_string())??;
    let data = post(connection, url, "application/octet-stream", bytes).await?;
    data["value"]["receiptId"].as_str().map(str::to_owned).ok_or("附件上传失败，未发送消息".into())
}

async fn rpc(connection: &mut Option<Connection>, entry: &Url, endpoint: &'static str, args: Value, rpc_id: &str) -> Result<Value, String> {
    let url = entry.join(&format!("/api/{endpoint}")).map_err(|e| e.to_string())?;
    let payload = json!({"type":"client-request","rpcId":rpc_id,"method":endpoint,"payload":{"args":args}});
    let mut data = post(connection, url, "application/json", payload.to_string().into_bytes()).await?;
    if data["rpcId"] != rpc_id { return Err("会话响应编号不匹配".into()); }
    if data["result"]["ok"] != true {
        return Err(format!("会话操作失败（{}）", data["result"]["error"]["code"].as_str().unwrap_or("DSH")));
    }
    Ok(data["result"]["value"].take())
}

async fn post(connection: &mut Option<Connection>, url: Url, media: &str, body: Vec<u8>) -> Result<Value, String> {
    let client = connection.as_ref().ok_or("本地对话已断开")?;
    let origin = url.origin().ascii_serialization();
    let mut reply = client.http.post(url).header(header::COOKIE, client.cookie.clone())
        .header(header::ORIGIN,origin)
        .header(header::CONTENT_TYPE,media).body(body).send().await
        .map_err(|_| "本地会话请求失败，请先检查会话状态")?;
    if reply.status() == reqwest::StatusCode::UNAUTHORIZED { *connection = None; }
    if !reply.status().is_success() { return Err(format!("本地会话请求失败（{}）",reply.status())); }
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| "无法读取会话响应")? {
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 { return Err("会话记录过长，请减少 limit".into()); }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "无法解析会话响应".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_session_scoped_actions_and_human_answers() {
        let archive: Request = serde_json::from_value(json!({"action":"archive","sessionId":"s"})).unwrap();
        assert_eq!(archive.endpoint(&[]).unwrap(), ("workspace/archiveSession",json!({"request":{"sessionId":"s"}})));
        assert!(serde_json::from_value::<Request>(json!({"action":"archive","sessionId":"s","stopActivity":true})).is_err());
        let send: Request = serde_json::from_value(json!({"action":"send","sessionId":"s","text":"", "messageId":"m",
            "attachments":["relative.txt"]})).unwrap();
        assert!(send.endpoint(&[]).is_err());
        let mut projected = json!({"values":{"userQuestions":{"active":[{"callId":"q", "state":"continued",
            "questions":[{"id":"a", "question":"请选择颜色", "options":[{"label":"蓝色"}]}]}]}}});
        let answers = [Answer { id:"a".into(),selected:vec!["蓝色".into()],custom:None }];
        assert!(verify_answers(&projected, "q", &answers).is_ok());
        assert!(verify_answers(&projected, "other", &answers).is_err());
        assert!(verify_answers(&projected, "q", &[]).is_err());
        projected["values"]["userQuestions"]["active"][0]["state"] = json!("open");
        assert!(verify_answers(&projected, "q", &answers).is_err());
        projected["values"]["userQuestions"]["active"][0]["state"] = json!("continued");
        projected["values"]["userQuestions"]["active"][0]["questions"][0]["intent"] = json!({"kind":"approval"});
        assert!(verify_answers(&projected, "q", &answers).is_err());
    }

    #[test]
    fn task_session_rpc_and_safe_history() {
        let request: Request = serde_json::from_value(json!({"action":"list"})).unwrap();
        assert_eq!(request.endpoint(&[]).unwrap(), ("session/list", json!({"_request":{}})));
        assert!(serde_json::from_value::<Request>(json!({"action":"create","cwd":"other"})).is_err());
        let request: Request = serde_json::from_value(json!({"action":"result","sessionId":"test"})).unwrap();
        assert_eq!(request.endpoint(&[]).unwrap().1["request"]["address"]["kind"], "session");
        let reply = request.result(&json!({"cursor":4, "hasMore":true, "records":[
            {"event":{"type":"tool/result","seq":1,"data":"private"}},
            {"event":{"type":"user/message","seq":2,"data":{"source":{"kind":"user","rpcId":"m1"},"content":[{"type":"text","text":"A"}]}}},
            {"event":{"type":"user/message","seq":3,"data":{"source":{"kind":"runtime-context"},"content":[{"type":"text","text":"private"}]}}},
            {"event":{"type":"assistant/message","seq":4,"data":{"message":{"content":[
                {"type":"thinking","thinking":"private"},{"type":"text","text":"B"}]}}}}
        ]})).unwrap();
        assert_eq!(reply["beforeSeq"], 1);
        assert_eq!(reply["messages"][0]["messageId"], "m1");
        assert_eq!(reply["messages"][1]["text"], "B");
        assert!(!reply.to_string().contains("private"));
    }
}
