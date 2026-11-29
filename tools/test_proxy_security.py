
"""Image proxy security checks without remote calls or real credentials."""
import importlib.util
import io
from pathlib import Path
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('guike_server', Path(__file__).parents[1] / 'web/server.py')
server = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(server)

class ProxySecurityTests(unittest.TestCase):
    def setUp(self):
        server.IMAGE_LIMIT.requests.clear()
        self.handler = object.__new__(server.H)
        self.handler.client_address = ('127.0.0.1', 1)
        self.handler.command = 'POST'
        self.handler.headers = {'Host': '127.0.0.1:4173', 'Origin': 'http://127.0.0.1:4173'}
        self.errors = []
        self.handler._json_error = lambda status, message: self.errors.append(status)

    def test_cross_origin_rejected(self):
        self.handler.headers['Origin'] = 'https://untrusted.example'
        self.assertFalse(self.handler._authorize(server.IMAGES_PATH, server.PROXY_TOKEN, server.IMAGE_LIMIT))
        self.assertEqual(self.errors, [403])

    def test_remote_requires_token(self):
        self.handler.client_address = ('192.0.2.3', 1)
        with patch.object(server, 'PROXY_TOKEN', ''):
            self.assertFalse(self.handler._authorize(server.IMAGES_PATH, server.PROXY_TOKEN, server.IMAGE_LIMIT))
        self.assertEqual(self.errors, [403])

    def test_configured_token_required(self):
        with patch.object(server, 'PROXY_TOKEN', 'synthetic-test-token'):
            self.assertFalse(self.handler._authorize(server.IMAGES_PATH, server.PROXY_TOKEN, server.IMAGE_LIMIT))
        self.assertEqual(self.errors, [401])

    def test_missing_upstream_configuration(self):
        with patch.object(server, 'PROXY_TOKEN', ''), patch.object(server, 'KEY', ''):
            self.assertFalse(self.handler._authorize(server.IMAGES_PATH, server.PROXY_TOKEN, server.IMAGE_LIMIT))
        self.assertEqual(self.errors, [503])

    def test_authorized_and_rate_limited(self):
        self.handler.headers['Authorization'] = 'Bearer synthetic-test-token'
        with patch.object(server, 'PROXY_TOKEN', 'synthetic-test-token'), patch.object(server, 'KEY', 'not-a-real-key'):
            for _ in range(server.RATE_MAX_REQUESTS):
                self.assertTrue(self.handler._authorize(server.IMAGES_PATH, server.PROXY_TOKEN, server.IMAGE_LIMIT))
            self.assertFalse(self.handler._authorize(server.IMAGES_PATH, server.PROXY_TOKEN, server.IMAGE_LIMIT))
        self.assertEqual(self.errors, [429])

    def test_oversize_body_rejected_before_read(self):
        self.handler.path = '/api/images'
        self.handler._authorize = lambda *args, **kwargs: True
        self.handler.headers['Content-Length'] = str(server.MAX_BODY_BYTES + 1)
        self.handler.rfile = io.BytesIO(b'unchanged')
        self.handler.do_POST()
        self.assertEqual(self.errors, [413])
        self.assertEqual(self.handler.rfile.tell(), 0)

if __name__ == '__main__':
    unittest.main(verbosity=2)

