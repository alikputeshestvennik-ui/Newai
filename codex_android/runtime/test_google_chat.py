import json
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import google_chat


class FakeSocket:
    def shutdown(self, _how):
        pass


class FakeResponse:
    def __init__(self, lines, status=200, body=b""):
        self.lines = lines
        self.status = status
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        pass

    def __iter__(self):
        return iter(self.lines)

    def read(self, _limit=-1):
        return self.body


class FakeConnection:
    def __init__(self, lines, status=200, body=b""):
        self.sock = FakeSocket()
        self.response = FakeResponse(lines, status=status, body=body)
        self.request_args = None

    def connect(self):
        pass

    def request(self, method, path, body=None, headers=None):
        self.request_args = (method, path, body, headers)

    def getresponse(self):
        return self.response

    def close(self):
        pass


class GoogleChatTest(unittest.TestCase):
    def test_missing_oauth_client_is_reported(self):
        with (
            patch.object(google_chat, "OAUTH_CLIENT_ID", ""),
            patch.object(google_chat, "OAUTH_CLIENT_SECRET", ""),
        ):
            with self.assertRaisesRegex(google_chat.GoogleError, "не настроен вход Google"):
                google_chat.GoogleSession("refresh-token").access_token()

    def test_request_maps_tools_calls_and_thought_signatures(self):
        generated = google_chat.tool_name("read_file", "functions")
        request = {
            "model": "gemini-3.1-pro-preview",
            "instructions": "Use the workspace.",
            "input": [
                {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Read note.txt"}]},
                {"type": "function_call", "call_id": "call_1", "name": "read_file",
                 "namespace": "functions", "arguments": '{"path":"note.txt"}'},
                {"type": "function_call_output", "call_id": "call_1", "output": "hello"},
            ],
            "tools": [{"type": "namespace", "name": "functions", "tools": [
                {"type": "function", "name": "read_file", "description": "Read a file",
                 "parameters": {"type": "object", "properties": {
                     "path": {"type": "string"}, "$schema": "ignored",
                 }, "required": ["path"], "additionalProperties": False}},
            ]}],
        }
        body, tools = google_chat.gemini_request(request, {"call_1": "signed"})

        self.assertEqual(body["model"], "gemini-3.1-pro-preview")
        self.assertEqual(body["request"]["systemInstruction"]["parts"][0]["text"], "Use the workspace.")
        self.assertEqual(body["request"]["contents"][1]["parts"][0]["functionCall"], {
            "name": generated, "args": {"path": "note.txt"},
        })
        self.assertEqual(body["request"]["contents"][1]["parts"][0]["thoughtSignature"], "signed")
        self.assertEqual(body["request"]["contents"][2]["parts"][0]["functionResponse"]["name"], generated)
        declaration = body["request"]["tools"][0]["functionDeclarations"][0]
        self.assertEqual(declaration["name"], generated)
        self.assertNotIn("$schema", declaration["parameters"]["properties"])
        self.assertNotIn("additionalProperties", declaration["parameters"])
        self.assertIn(generated, tools)

    def test_adapter_streams_text_and_preserves_function_call_signature(self):
        generated = google_chat.tool_name("read_file", "functions")
        first_chunk = {"response": {
            "candidates": [{"content": {"parts": [{
                "functionCall": {"name": generated, "args": {"path": "note.txt"}},
                "thoughtSignature": "signature-value",
            }]}, "finishReason": "STOP"}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 4, "totalTokenCount": 14},
        }}
        second_chunk = {"response": {
            "candidates": [{"content": {"parts": [{"text": "Done"}]}, "finishReason": "STOP"}],
            "usageMetadata": {"promptTokenCount": 20, "candidatesTokenCount": 2, "totalTokenCount": 22},
        }}
        connections = [
            FakeConnection([b"data: " + json.dumps(first_chunk).encode() + b"\n\n"]),
            FakeConnection([b"data: " + json.dumps(second_chunk).encode() + b"\n\n"]),
        ]
        tools = [{"type": "namespace", "name": "functions", "tools": [
            {"type": "function", "name": "read_file", "parameters": {"type": "object"}},
        ]}]

        def post(url, token, body):
            req = urllib.request.Request(url + "/responses", json.dumps(body).encode(), {
                "Authorization": "Bearer " + token,
            })
            with urllib.request.urlopen(req, timeout=5) as response:
                return [json.loads(line[6:]) for line in response if line.startswith(b"data: ")]

        def connection(*_args, **_kwargs):
            return connections.pop(0)

        with (
            patch.object(google_chat.GoogleSession, "access_token", return_value="access-token"),
            patch.object(google_chat.GoogleSession, "project_id", return_value="project-1"),
            patch.object(google_chat.http.client, "HTTPSConnection", side_effect=connection),
            google_chat.adapter("refresh-token") as (url, token),
        ):
            first = post(url, token, {
                "model": "gemini-3.1-pro-preview", "instructions": "Work", "tools": tools,
                "input": [{"type": "message", "role": "user", "content": "Read note.txt"}],
            })
            call = next(event["item"] for event in first if event["type"] == "response.output_item.done")
            self.assertEqual(call["type"], "function_call")

            second = post(url, token, {
                "model": "gemini-3.1-pro-preview", "instructions": "Work", "tools": tools,
                "input": [
                    {"type": "message", "role": "user", "content": "Read note.txt"},
                    call,
                    {"type": "function_call_output", "call_id": call["call_id"], "output": "hello"},
                ],
            })
            self.assertTrue(any(event["type"] == "response.output_text.delta" and event["delta"] == "Done"
                                for event in second))
            self.assertEqual(second[-1]["type"], "response.completed")

        summary = next(event for event in second if event["type"] == "response.completed")
        self.assertEqual(summary["response"]["usage"]["input_tokens"], 20)

    def test_load_code_assist_403_includes_google_error(self):
        upstream_error = {
            "error": {
                "code": 403,
                "message": "User not permitted in this location.",
                "status": "PERMISSION_DENIED",
                "details": [{"reason": "LOCATION_NOT_SUPPORTED"}],
            },
        }
        with patch.object(google_chat, "_json_request", return_value=(403, upstream_error)):
            with self.assertRaises(google_chat.GoogleError) as raised:
                google_chat.GoogleSession("refresh-token-403").project_id("access-token")

        message = str(raised.exception)
        self.assertEqual(raised.exception.status, 403)
        self.assertIn("HTTP 403", message)
        self.assertIn("PERMISSION_DENIED", message)
        self.assertIn("User not permitted in this location.", message)
        self.assertIn("LOCATION_NOT_SUPPORTED", message)

    def test_stream_403_forwards_google_error_to_responses_client(self):
        upstream_error = {
            "error": {
                "code": 403,
                "message": "Gemini Code Assist is not available for this account.",
                "status": "PERMISSION_DENIED",
            },
        }
        connection = FakeConnection([], status=403, body=json.dumps(upstream_error).encode())
        with (
            patch.object(google_chat.GoogleSession, "access_token", return_value="access-token"),
            patch.object(google_chat.GoogleSession, "project_id", return_value="project-1"),
            patch.object(google_chat.http.client, "HTTPSConnection", return_value=connection),
            google_chat.adapter("refresh-token") as (url, token),
        ):
            request = urllib.request.Request(url + "/responses", json.dumps({
                "model": "gemini-3.1-pro-preview", "input": "Привет",
            }).encode(), {"Authorization": "Bearer " + token})
            with self.assertRaises(urllib.error.HTTPError) as raised:
                urllib.request.urlopen(request, timeout=5)

        body = json.loads(raised.exception.read())
        raised.exception.close()
        message = body["error"]["message"]
        self.assertEqual(raised.exception.code, 403)
        self.assertIn("HTTP 403", message)
        self.assertIn("PERMISSION_DENIED", message)
        self.assertIn("Gemini Code Assist is not available for this account.", message)

    def test_request_body_contains_project_and_access_token(self):
        chunk = {"response": {"candidates": [{"content": {"parts": [{"text": "Hi"}]}, "finishReason": "STOP"}]}}
        connection = FakeConnection([b"data: " + json.dumps(chunk).encode() + b"\n\n"])
        with (
            patch.object(google_chat.GoogleSession, "access_token", return_value="access-token"),
            patch.object(google_chat.GoogleSession, "project_id", return_value="project-1"),
            patch.object(google_chat.http.client, "HTTPSConnection", return_value=connection),
            google_chat.adapter("refresh-token") as (url, token),
        ):
            request = urllib.request.Request(url + "/responses", json.dumps({
                "model": "gemini-3.1-pro-preview", "input": "Привет",
            }).encode(), {"Authorization": "Bearer " + token})
            with urllib.request.urlopen(request, timeout=5) as response:
                list(response)
        method, path, body, headers = connection.request_args
        self.assertEqual(method, "POST")
        self.assertIn("streamGenerateContent?alt=sse", path)
        self.assertEqual(json.loads(body)["project"], "project-1")
        self.assertEqual(headers["Authorization"], "Bearer access-token")
        self.assertNotIn("refresh-token", body)


if __name__ == "__main__":
    unittest.main()
