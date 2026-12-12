//! A single local API peer per embedded DSH workbench. Use its public session
//! controller without exposing the Web login URL or an arbitrary RPC endpoint.
use super::{DshProcesses, LocalModel};
use reqwest::{Client, header};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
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
    Create {},
    Status { session_id: String },
    Rename { session_id: String, title: String },
    SelectModel { session_id: String, model: String },
    Send { session_id: String, text: String, message_id: String },
    Cancel { session_id: String },
    Result { session_id: String, before_seq: Option<u64>, through_seq: Option<u64>, limit: Option<u32> },
}

impl Request {
    fn endpoint(&self, models: &[LocalModel]) -> Result<(&'static str, Value), String> {
        let (method, request) = match self {
            Self::List { .. } => return Ok(("list", json!({"_request": {}}))),
            Self::Create {} => ("create", json!({})),
            Self::Status { session_id } => ("state", json!({"sessionId":session_id})),
            Self::Rename { session_id, title } => {
                if title.trim().is_empty() { return Err("标题不能为空".into()); }
                ("rename", json!({"sessionId":session_id,"title":title}))
            }
            Self::SelectModel { session_id, model } => {
                let index = models.iter().position(|item| &item.model == model).ok_or("模型不在本地对话列表中")?;
                ("selectModel", json!({"sessionId":session_id,"model":model,"provider":format!("llmchat-local-{index}")}))
            }
            Self::Send { session_id, text, message_id } => {
                if text.trim().is_empty() || message_id.trim().is_empty() { return Err("消息正文和消息编号不能为空".into()); }
                ("prompt", json!({"sessionId":session_id,"requestId":message_id,"mode":"queue",
                    "content":[{"type":"text","text":text}]}))
            }
            Self::Cancel { session_id } => ("cancel", json!({"sessionId":session_id})),
            Self::Result { session_id, before_seq, through_seq, limit } => {
                let mut data = json!({"address":{"kind":"session","sessionId":session_id},"maxMessages":limit.unwrap_or(24).clamp(1,100)});
                if let Some(seq) = before_seq { data["beforeSeq"] = json!(seq); }
                if let Some(seq) = through_seq { data["throughSeq"] = json!(seq); }
                ("events", data)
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
                        "blank":r["blank"],"title":r["projections"]["values"]["title"].as_str()})).collect();
                json!({"items":items, "total":rows.len()})
            }
            Self::Status { session_id } => json!({"sessionId":session_id,"active":value["active"],"running":value["running"],
                "pendingInput":value["pendingInput"], "queued":value["queue"].as_array().map_or(0,Vec::len), "cursor":value["cursor"]}),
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
                    if text.is_empty() { return None; }
                    let mut item = json!({"seq":event["seq"], "role":role, "text":text});
                    if let Some(id) = message["source"]["rpcId"].as_str() { item["messageId"] = json!(id); }
                    Some(item)
                }).collect();
                json!({"sessionId":session_id, "messages":messages, "throughSeq":value["cursor"], "hasMore":value["hasMore"],
                    "beforeSeq":rows.first().and_then(|record| record["event"]["seq"].as_u64())})
            }
            Self::Create {} => json!({"sessionId":value["sessionId"].as_str().ok_or("未返回会话编号")?}),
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
    let (entry, peer, method, args) = {
        let state = app.state::<DshProcesses>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let workbench = guard.as_mut().ok_or("对话工作区未启动")?;
        if workbench.process.try_wait().map_err(|e| e.to_string())?.is_some() { return Err("对话工作区已退出".into()); }
        let (method, args) = request.endpoint(&workbench.models)?;
        (workbench.url.clone().ok_or("对话工作区正在启动")?, workbench.peer.clone(), method, args)
    };
    let mut connection = peer.lock().await;
    if connection.is_none() { *connection = Some(Connection::connect(entry.clone()).await?); }
    let client = connection.as_ref().unwrap();
    let endpoint = format!("session/{method}");
    let url = entry.join(&format!("/api/{endpoint}")).map_err(|e| e.to_string())?;
    let payload = json!({"type":"client-request","rpcId":rpc_id,"method":endpoint,"payload":{"args":args}});
    let mut reply = client.http.post(url).header(header::COOKIE, client.cookie.clone())
        .header(header::ORIGIN,entry.origin().ascii_serialization())
        .header(header::CONTENT_TYPE,"application/json").body(payload.to_string()).send().await
        .map_err(|_| "本地会话请求失败，请先检查会话状态")?;
    if reply.status() == reqwest::StatusCode::UNAUTHORIZED { *connection = None; }
    if !reply.status().is_success() { return Err(format!("本地会话请求失败（{}）",reply.status())); }
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| "无法读取会话响应")? {
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 { return Err("会话记录过长，请减少 limit".into()); }
        bytes.extend_from_slice(&chunk);
    }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| "无法解析会话响应")?;
    if data["rpcId"] != rpc_id { return Err("会话响应编号不匹配".into()); }
    if data["result"]["ok"] != true {
        return Err(format!("会话操作失败（{}）", data["result"]["error"]["code"].as_str().unwrap_or("DSH")));
    }
    request.result(&data["result"]["value"])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_session_rpc_and_safe_history() {
        let request: Request = serde_json::from_value(json!({"action":"list"})).unwrap();
        assert_eq!(request.endpoint(&[]).unwrap(), ("list", json!({"_request":{}})));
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
