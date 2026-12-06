"""Adapt Gemini Code Assist streaming to the Responses API used by Codex."""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import secrets
import socket
import threading
import time
import urllib.parse


API_HOST = "cloudcode-pa.googleapis.com"
TOKEN_HOST = "oauth2.googleapis.com"
API_PREFIX = "/v1internal"
OAUTH_CLIENT_ID = os.environ.get("GOOGLE_OAUTH_CLIENT_ID", "").strip()
OAUTH_CLIENT_SECRET = os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET", "").strip()
SOCKET_TIMEOUT = 90
FIRST_OUTPUT_TIMEOUT = 120
METADATA = {
    "ideType": "IDE_UNSPECIFIED",
    "platform": "PLATFORM_UNSPECIFIED",
    "pluginType": "GEMINI",
}
_TOKENS: dict[str, tuple[str, float]] = {}
_PROJECTS: dict[str, str] = {}
_CACHE_LOCK = threading.Lock()


class GoogleError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _cache_key(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _json_request(host: str, path: str, payload: dict | None, access_token: str = "",
                  form: bool = False, timeout: int = 35) -> tuple[int, dict]:
    body = ""
    content_type = "application/json"
    if payload is not None:
        if form:
            body = urllib.parse.urlencode(payload)
            content_type = "application/x-www-form-urlencoded"
        else:
            body = json.dumps(payload, ensure_ascii=False)
    headers = {"Content-Type": content_type, "Accept": "application/json"}
    if access_token:
        headers["Authorization"] = "Bearer " + access_token
    connection = http.client.HTTPSConnection(host, timeout=timeout)
    try:
        connection.request("POST", path, body=body or None, headers=headers)
        response = connection.getresponse()
        raw = response.read(1024 * 1024).decode(errors="replace")
        try:
            parsed = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            parsed = {}
        return response.status, parsed if isinstance(parsed, dict) else {"value": parsed}
    finally:
        connection.close()


def _error_message(payload: dict, fallback: str) -> str:
    error = payload.get("error")
    if isinstance(error, dict):
        message = error.get("message")
        if isinstance(message, str) and message.strip():
            return message.strip()[:500]
    if isinstance(error, str) and error.strip():
        return error.strip()[:500]
    return fallback


def _upstream_error_message(status: int, payload: dict, fallback: str) -> str:
    error = payload.get("error")
    message = _error_message(payload, fallback)
    code = None
    reason = None
    detail_reasons = []
    if isinstance(error, dict):
        code = error.get("code")
        reason = error.get("status")
        details = error.get("details")
        if isinstance(details, list):
            for detail in details:
                if not isinstance(detail, dict):
                    continue
                detail_reason = detail.get("reason")
                if isinstance(detail_reason, str) and detail_reason.strip():
                    detail_reason = detail_reason.strip()
                    if detail_reason not in detail_reasons:
                        detail_reasons.append(detail_reason)
                if len(detail_reasons) >= 4:
                    break
    result = f"Google Code Assist: HTTP {status}"
    if isinstance(code, int) and code != status:
        result += f" (code {code})"
    if isinstance(reason, str) and reason.strip():
        result += " " + reason.strip()
    if message and message != fallback:
        result += ": " + message
    elif fallback and message == fallback:
        result += ": " + fallback
    if detail_reasons:
        result += " [" + ", ".join(detail_reasons) + "]"
    return result[:1200]


class GoogleSession:
    def __init__(self, refresh_token: str):
        self.refresh_token = refresh_token

    def access_token(self) -> str:
        if not OAUTH_CLIENT_ID or not OAUTH_CLIENT_SECRET:
            raise GoogleError(503, "В этой сборке не настроен вход Google. Пересобери APK через CI.")
        key = _cache_key(self.refresh_token)
        with _CACHE_LOCK:
            cached = _TOKENS.get(key)
        if cached:
            token, expires_at = cached
            if expires_at > time.time() + 60:
                return token
        status, payload = _json_request(TOKEN_HOST, "/token", {
            "client_id": OAUTH_CLIENT_ID,
            "client_secret": OAUTH_CLIENT_SECRET,
            "refresh_token": self.refresh_token,
            "grant_type": "refresh_token",
        }, form=True)
        if status in (400, 401):
            raise GoogleError(401, "Google больше не принимает вход. Войди в аккаунт заново.")
        if status != 200:
            raise GoogleError(502, f"Google не обновил сессию (HTTP {status}). Попробуй ещё раз.")
        token = payload.get("access_token")
        if not isinstance(token, str) or not token.strip():
            raise GoogleError(502, "Google вернул пустой токен доступа.")
        expires_in = payload.get("expires_in")
        lifetime = expires_in if isinstance(expires_in, (int, float)) else 3600
        with _CACHE_LOCK:
            _TOKENS[key] = (token.strip(), time.time() + max(60, lifetime))
        return token.strip()

    def project_id(self, access_token: str) -> str:
        key = _cache_key(self.refresh_token)
        with _CACHE_LOCK:
            cached = _PROJECTS.get(key)
        if cached:
            return cached
        status, payload = _json_request(API_HOST, API_PREFIX + ":loadCodeAssist", {
            "metadata": METADATA,
        }, access_token)
        if status == 401:
            raise GoogleError(401, "Сессия Google истекла. Войди в аккаунт заново.")
        if status == 403:
            raise GoogleError(403, _upstream_error_message(status, payload, "Google отклонила Code Assist."))
        if status != 200:
            raise GoogleError(502, _error_message(payload, f"Google Code Assist недоступен (HTTP {status})."))
        project = payload.get("cloudaicompanionProject")
        if isinstance(project, str) and project.strip():
            with _CACHE_LOCK:
                _PROJECTS[key] = project.strip()
            return project.strip()
        project = self._onboard(access_token, payload)
        with _CACHE_LOCK:
            _PROJECTS[key] = project
        return project

    def _onboard(self, access_token: str, loaded: dict) -> str:
        tiers = loaded.get("allowedTiers") or []
        tier = next((item for item in tiers if isinstance(item, dict) and item.get("isDefault")), None)
        if tier is None:
            tier = next((item for item in tiers if isinstance(item, dict) and item.get("id")), None)
        if tier is None:
            raise GoogleError(403, "В аккаунте не включён Gemini Code Assist. Проверь подписку Google AI Pro.")
        payload = {
            "tierId": tier.get("id"),
            "metadata": METADATA,
        }
        if tier.get("id") != "free-tier":
            payload["cloudaicompanionProject"] = None
        status, operation = _json_request(API_HOST, API_PREFIX + ":onboardUser", payload, access_token)
        if status != 200:
            raise GoogleError(403, _upstream_error_message(
                status, operation, "Google не включила Code Assist для аккаунта.",
            ))
        for _ in range(12):
            response = operation.get("response") or {}
            project = response.get("cloudaicompanionProject") if isinstance(response, dict) else None
            if isinstance(project, dict) and isinstance(project.get("id"), str) and project["id"].strip():
                return project["id"].strip()
            if operation.get("done"):
                break
            name = operation.get("name")
            if not isinstance(name, str) or not name.strip():
                break
            time.sleep(3)
            connection = http.client.HTTPSConnection(API_HOST, timeout=35)
            try:
                connection.request("GET", API_PREFIX + "/" + name.lstrip("/"), headers={
                    "Authorization": "Bearer " + access_token,
                    "Accept": "application/json",
                })
                upstream = connection.getresponse()
                raw = upstream.read(1024 * 1024).decode(errors="replace")
                if upstream.status != 200:
                    break
                operation = json.loads(raw) if raw else {}
            finally:
                connection.close()
        raise GoogleError(403, "Google создала проект Code Assist, но не вернула его идентификатор.")


def tool_name(name: str, namespace: str | None) -> str:
    if not namespace:
        return re.sub(r"[^a-zA-Z0-9_-]", "_", name)[:64]
    identity = f"{namespace}.{name}"
    prefix = re.sub(r"[^a-zA-Z0-9_-]", "_", identity)[:48]
    return prefix + "_" + hashlib.sha256(identity.encode()).hexdigest()[:12]


def _clean_schema(value):
    if isinstance(value, list):
        return [_clean_schema(item) for item in value]
    if not isinstance(value, dict):
        return value
    allowed = {
        "type", "format", "description", "nullable", "enum", "items", "properties",
        "required", "anyOf", "minimum", "maximum", "minItems", "maxItems",
        "minLength", "maxLength", "pattern", "default", "propertyOrdering",
    }
    return {key: _clean_schema(item) for key, item in value.items() if key in allowed}


def _gemini_tools(definitions, namespace=None):
    for tool in definitions:
        kind = tool.get("type")
        if kind == "namespace":
            yield from _gemini_tools(tool.get("tools", []), tool.get("name"))
        elif kind in ("function", "custom"):
            generated = tool_name(tool["name"], namespace)
            declaration = {
                "name": generated,
                "description": tool.get("description") or "",
            }
            if kind == "custom":
                declaration["parameters"] = {
                    "type": "object",
                    "properties": {"input": {"type": "string", "description": "Full raw tool input"}},
                    "required": ["input"],
                }
            else:
                declaration["parameters"] = _clean_schema(
                    tool.get("parameters") or {"type": "object", "properties": {}}
                )
            yield generated, (tool, namespace), declaration


def _text_content(content) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return str(content or "")
    parts = []
    for item in content:
        if not isinstance(item, dict):
            continue
        if item.get("type") in ("input_text", "output_text", "text") and isinstance(item.get("text"), str):
            parts.append(item["text"])
    return "\n".join(parts)


def _image_part(item: dict):
    image = item.get("image_url")
    if isinstance(image, dict):
        image = image.get("url")
    if not isinstance(image, str) or not image.startswith("data:"):
        return None
    header, _, data = image.partition(",")
    if ";base64" not in header:
        return None
    mime = header.removeprefix("data:").split(";", 1)[0] or "image/png"
    return {"inlineData": {"mimeType": mime, "data": data}}


def gemini_request(request: dict, signatures: dict[str, str]):
    tools = {}
    declarations = []
    for generated, details, declaration in _gemini_tools(request.get("tools", [])):
        tools[generated] = details
        declarations.append(declaration)

    contents = []
    system_parts = []
    if isinstance(request.get("instructions"), str) and request["instructions"].strip():
        system_parts.append(request["instructions"].strip())
    pending_calls = {}
    items = request.get("input", [])
    if isinstance(items, str):
        items = [{"type": "message", "role": "user", "content": items}]
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        kind = item.get("type", "message")
        if kind == "message":
            role = item.get("role")
            text = _text_content(item.get("content"))
            if role in ("developer", "system"):
                if text.strip():
                    system_parts.append(text.strip())
                continue
            if not text and not isinstance(item.get("content"), list):
                continue
            parts = []
            if text:
                parts.append({"text": text})
            if isinstance(item.get("content"), list):
                for part in item["content"]:
                    if isinstance(part, dict) and part.get("type") in ("input_image", "image_url"):
                        image = _image_part(part)
                        if image:
                            parts.append(image)
            if not parts:
                continue
            gemini_role = "model" if role == "assistant" else "user"
            if contents and contents[-1]["role"] == gemini_role:
                contents[-1]["parts"].extend(parts)
            else:
                contents.append({"role": gemini_role, "parts": parts})
        elif kind in ("function_call", "custom_tool_call"):
            call_id = item.get("call_id") or ""
            generated = tool_name(item.get("name", ""), item.get("namespace"))
            pending_calls[call_id] = generated
            if kind == "function_call":
                raw = item.get("arguments") or "{}"
                try:
                    arguments = json.loads(raw) if isinstance(raw, str) else raw
                except json.JSONDecodeError:
                    arguments = {}
            else:
                raw_input = item.get("input")
                arguments = {"input": raw_input if isinstance(raw_input, str) else json.dumps(raw_input, ensure_ascii=False)}
            part = {"functionCall": {"name": generated, "args": arguments}}
            signature = signatures.get(call_id)
            if signature:
                part["thoughtSignature"] = signature
            if contents and contents[-1]["role"] == "model":
                contents[-1]["parts"].append(part)
            else:
                contents.append({"role": "model", "parts": [part]})
        elif kind in ("function_call_output", "custom_tool_call_output"):
            generated = pending_calls.get(item.get("call_id")) or tool_name(item.get("name", ""), None)
            output = item.get("output")
            if not isinstance(output, str):
                output = json.dumps(output, ensure_ascii=False)
            part = {"functionResponse": {"name": generated, "response": {"result": output}}}
            if contents and contents[-1]["role"] == "user" and all(
                "functionResponse" in part for part in contents[-1]["parts"]
            ):
                contents[-1]["parts"].append(part)
            else:
                contents.append({"role": "user", "parts": [part]})

    body = {
        "model": request.get("model", ""),
        "request": {"contents": contents},
    }
    if system_parts:
        body["request"]["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    if declarations:
        body["request"]["tools"] = [{"functionDeclarations": declarations}]
    generation = {}
    max_tokens = request.get("max_output_tokens")
    if isinstance(max_tokens, int) and max_tokens > 0:
        generation["maxOutputTokens"] = max_tokens
    if generation:
        body["request"]["generationConfig"] = generation
    return body, tools


def _response_tool(call_id: str, generated: str, arguments: dict, tools: dict) -> dict:
    tool, namespace = tools.get(generated, ({"type": "function", "name": generated}, None))
    encoded = json.dumps(arguments, ensure_ascii=False, separators=(",", ":"))
    item = {
        "id": "fc_" + secrets.token_hex(12),
        "call_id": call_id,
        "name": tool.get("name", generated),
    }
    if namespace:
        item["namespace"] = namespace
    if tool.get("type") == "custom":
        value = arguments.get("input") if isinstance(arguments, dict) else arguments
        if not isinstance(value, str):
            value = json.dumps(value, ensure_ascii=False)
        item.update(type="custom_tool_call", input=value)
    else:
        item.update(type="function_call", arguments=encoded)
    return item


def responses_stream(upstream, tools, signatures, emit, first_output_received):
    response_id = "resp_" + secrets.token_hex(12)
    message = {"type": "message", "role": "assistant", "id": "msg_" + secrets.token_hex(12), "content": []}
    text = []
    calls = []
    usage = None
    finish = None
    emit("response.created", response={"id": response_id})
    for line in upstream:
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if not data or data == b"[DONE]":
            continue
        chunk = json.loads(data)
        if isinstance(chunk, dict) and chunk.get("error"):
            raise ValueError(_error_message(chunk, "Google вернула ошибку в потоке генерации"))
        payload = chunk.get("response") if isinstance(chunk, dict) and isinstance(chunk.get("response"), dict) else chunk
        if not isinstance(payload, dict):
            continue
        metadata = payload.get("usageMetadata") or {}
        if metadata:
            usage = {
                "input_tokens": int(metadata.get("promptTokenCount") or 0),
                "output_tokens": int(metadata.get("candidatesTokenCount") or 0),
                "total_tokens": int(metadata.get("totalTokenCount") or 0),
            }
        for candidate in payload.get("candidates") or []:
            if not isinstance(candidate, dict):
                continue
            finish = candidate.get("finishReason") or finish
            content = candidate.get("content") or {}
            for part in content.get("parts") or []:
                if not isinstance(part, dict) or part.get("thought"):
                    continue
                if isinstance(part.get("text"), str) and part["text"]:
                    if not text:
                        first_output_received()
                        emit("response.output_item.added", item=message, output_index=0)
                    text.append(part["text"])
                    emit("response.output_text.delta", item_id=message["id"], output_index=0,
                         content_index=0, delta=part["text"])
                function_call = part.get("functionCall")
                if isinstance(function_call, dict):
                    arguments = function_call.get("args") or {}
                    if isinstance(arguments, str):
                        try:
                            arguments = json.loads(arguments)
                        except json.JSONDecodeError:
                            arguments = {}
                    calls.append({
                        "name": function_call.get("name") or "",
                        "arguments": arguments,
                        "signature": part.get("thoughtSignature") or "",
                    })
    normalized = str(finish or "").upper()
    if normalized in ("MALFORMED_FUNCTION_CALL", "UNEXPECTED_TOOL_CALL"):
        raise ValueError("Google вернула некорректный вызов инструмента")
    if not text and not calls:
        raise ValueError("Google завершила ответ без текста и вызова инструмента")

    items = []
    if text:
        message["content"] = [{"type": "output_text", "text": "".join(text)}]
        message["status"] = "completed"
        items.append(message)
        emit("response.output_item.done", item=message, output_index=0)
    if normalized in ("MAX_TOKENS", "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"):
        reason = "max_output_tokens" if normalized == "MAX_TOKENS" else "content_filter"
        if text:
            message["status"] = "incomplete"
        emit("response.incomplete", response={
            "id": response_id, "incomplete_details": {"reason": reason}, "usage": usage, "output": items,
        })
        return
    for call in calls:
        call_id = "call_" + secrets.token_hex(12)
        if not call["name"]:
            raise ValueError("Google вернула вызов инструмента без имени")
        if call["signature"]:
            signatures[call_id] = call["signature"]
        item = _response_tool(call_id, call["name"], call["arguments"], tools)
        first_output_received()
        emit("response.output_item.added", item=item, output_index=len(items))
        emit("response.output_item.done", item=item, output_index=len(items))
        items.append(item)
    emit("response.completed", response={"id": response_id, "usage": usage, "output": items})


@contextlib.contextmanager
def adapter(refresh_token: str):
    local_token = secrets.token_urlsafe(32)
    signatures: dict[str, str] = {}
    session = GoogleSession(refresh_token)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            return

        def do_POST(self):
            if self.path != "/responses":
                self.send_error(404)
                return
            if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + local_token):
                self.send_error(401)
                return
            try:
                length = int(self.headers.get("Content-Length"))
                if not 0 < length <= 64 * 1024 * 1024:
                    raise ValueError("invalid body size")
                request = json.loads(self.rfile.read(length))
                body, tools = gemini_request(request, signatures)
            except (AttributeError, KeyError, TypeError, ValueError):
                self.send_error(400, "Invalid Responses request")
                return
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.forward(body, tools)

        def send_failure(self, status, message):
            data = json.dumps({"error": {"message": message}}, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(data)

        def forward(self, body, tools):
            started = time.monotonic()
            expired = threading.Event()
            timeout_message = (
                f"Google не начала ответ за {FIRST_OUTPUT_TIMEOUT} сек. "
                "Попробуй ещё раз или выбери другую модель."
            )
            timer = None
            try:
                token = session.access_token()
                project = session.project_id(token)
                body["project"] = project
                connection = http.client.HTTPSConnection(API_HOST, timeout=SOCKET_TIMEOUT)
                try:
                    connection.connect()
                    sock = connection.sock

                    def expire():
                        expired.set()
                        with contextlib.suppress(OSError):
                            sock.shutdown(socket.SHUT_RDWR)

                    remaining = max(0, FIRST_OUTPUT_TIMEOUT - (time.monotonic() - started))
                    timer = threading.Timer(remaining, expire)
                    timer.daemon = True
                    timer.start()
                    connection.request("POST", API_PREFIX + ":streamGenerateContent?alt=sse",
                                       body=json.dumps(body, ensure_ascii=False), headers={
                                           "Content-Type": "application/json",
                                           "Accept": "text/event-stream",
                                           "Authorization": "Bearer " + token,
                                       })
                    response = connection.getresponse()
                    with response:
                        self.forward_response(response, tools, lambda: timer and timer.cancel(), expired, timeout_message)
                finally:
                    connection.close()
            except GoogleError as exc:
                self.send_failure(exc.status, exc.message)
            except (OSError, http.client.HTTPException, TimeoutError) as exc:
                if expired.is_set() or isinstance(exc, TimeoutError):
                    self.send_failure(504, timeout_message)
                else:
                    self.send_failure(502, "Не удалось получить ответ от Google. Проверь подключение и повтори.")
            finally:
                if timer is not None:
                    timer.cancel()

        def forward_response(self, response, tools, first_output_received, expired, timeout_message):
            if response.status != 200:
                raw = response.read(64 * 1024).decode(errors="replace")
                try:
                    payload = json.loads(raw) if raw else {}
                except json.JSONDecodeError:
                    payload = {}
                message = _upstream_error_message(
                    response.status, payload, f"Google Code Assist вернула HTTP {response.status}.",
                )
                if response.status == 401:
                    message += " Войди в аккаунт заново."
                self.send_failure(response.status, message)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()

            def emit(kind, **data):
                event = json.dumps({"type": kind, **data}, ensure_ascii=False)
                self.wfile.write(f"event: {kind}\ndata: {event}\n\n".encode())

            try:
                responses_stream(response, tools, signatures, emit, first_output_received)
            except (OSError, KeyError, ValueError, TypeError, json.JSONDecodeError, http.client.HTTPException) as exc:
                message = "Ошибка потока Google: " + str(exc)[:250]
                if expired.is_set():
                    message = timeout_message
                with contextlib.suppress(OSError):
                    emit("response.failed", response={"error": {"code": "google_stream_error", "message": message}})

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", local_token
        finally:
            server.shutdown()
            thread.join()
