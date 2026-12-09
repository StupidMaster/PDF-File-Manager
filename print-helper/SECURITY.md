# Local Print Helper Security

The Windows installer uses its local `config.json` to pre-allow
`https://stupidmaster.github.io` and `https://soms.local`. These permissions cover
each entire origin, not only a particular URL path. Its launcher passes that
configuration to the helper without changing global environment variables.
The environment-variable instructions below apply when running `server.js` directly.

The print helper binds to `127.0.0.1` only. It also validates browser origins before it accepts printer-related requests.

By default, browser requests are accepted only from loopback origins such as `http://localhost` or `http://127.0.0.1`.

Modern browsers may report `http://localhost` to `http://127.0.0.1:9100` as a cross-site private-network request because the host strings differ. The helper permits that browser metadata only after the exact `Origin` has passed this allowlist. Unapproved and opaque origins remain blocked, and the service remains bound exclusively to `127.0.0.1`.

If SOMS is opened in the browser through a LAN hostname or IP address, set the Windows environment variable `PDF_PRINT_HELPER_ALLOWED_ORIGINS` before starting the helper. Use a comma-separated list of exact origins, including the scheme and port when applicable.

Example:

```text
PDF_PRINT_HELPER_ALLOWED_ORIGINS=http://192.168.1.25,http://registrar-pc.local
```

Do not use `*`. Native/local requests that do not send an `Origin` header remain supported.
