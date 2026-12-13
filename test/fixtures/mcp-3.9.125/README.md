The own-tool and server-identity decision of the pinned MCP, vendored so the tests run the real hook logic.

These nine files are `dist/` of `@getmarrow/mcp` 3.9.125 (marrow-mcp
`6c5565777d5cd4166ac56de548b2c76c8b0104e5`; the packed tarball's integrity is `MCP_ADAPTER_INTEGRITY`
in `src/pins.js`), byte for byte: `own-server-identity.js` (the Codex and Cursor server proof,
`isOfficialMarrowMcpEventOnHost`, the npm project-config rule, `INSTALLER_RUNTIME_CORE_SHA256`),
`own-tool.js` (the label rule) and what they require (`redact.js` requires `key-class.js`, new in 3.9.109). `test/own-tool-matchers.test.js` pins each file
by sha256 and fails when the MCP pin moves without these files being replaced.

The release chain re-verifies the pin against the published tarball before the installer is published.
