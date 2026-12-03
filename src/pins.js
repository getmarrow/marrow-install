// The Marrow packages this installer pins into hooks, MCP configuration and request headers.
// This is the only place they are set: a release changes the MCP version, source SHA and
// integrity here together (and the SDK pair together), and the tests read them from here.
//
// The MCP pin is @getmarrow/mcp 3.9.118, the release commit marrow-mcp 5e3c15df. The integrity is the
// sha512 of that release's packed tarball (npm pack --ignore-scripts from a clean checkout, Node 22.23,
// npm 10.9), and the source SHA is the release commit. The nine files in test/fixtures/mcp-3.9.118 are
// dist/ of the same tarball, byte for byte, and MANIFEST.json there records them. The SDK pin is
// @getmarrow/sdk 3.8.1, whose packed tarball the MCP release's lockfile and exact dependency also name.
// THE RELEASE CHAIN MUST RE-VERIFY THIS PIN
// AGAINST THE PUBLISHED @getmarrow/mcp@3.9.118 TARBALL BEFORE THIS INSTALLER IS PUBLISHED, and
// change the source SHA and integrity here if the published tarball differs. The same goes for the
// published @getmarrow/sdk@3.8.1 tarball and SDK_ADAPTER_INTEGRITY.
module.exports = Object.freeze({
  MCP_ADAPTER_VERSION: '3.9.118',
  MCP_ADAPTER_SOURCE_SHA: '5e3c15dfad1ced65fc3fba72c386e53bf0d688b1',
  MCP_ADAPTER_INTEGRITY: 'sha512-cfBKXQuGlK4MTPbBUgb3AlG7hJlL3FcnECTzI2qeKc1rxIi3SeN12hoHdSeCN5D48oxstcLj6Yfq10eVUXROIg==',
  // The first MCP version that ships the host-approval hook entrypoints
  // (claude-permission-request-hook, cursor-context-hook, gemini-context-hook) and reads Cursor's
  // shell/MCP execution events and Gemini's BeforeAgent prompt. The installer writes the
  // host-approval hook layout only when the MCP version it pins (or a registry-verified newer
  // one) is at or above this; an older target keeps the earlier layout, because its MCP cannot
  // answer those hooks and Cursor shell and MCP calls would then go ungated. Set this to the
  // version the host-approvals MCP is published as when the release re-pins the MCP above.
  MCP_HOST_APPROVAL_HOOKS_SINCE: '3.9.99',
  // The SDK pin, at the backend's parity version. Change version and integrity together.
  SDK_ADAPTER_VERSION: '3.8.1',
  SDK_ADAPTER_INTEGRITY: 'sha512-3nb+sqHcAPITn6ecsYh/AiWrol7OhrCSfp1sH96eaajqoadfGOXOJNCEz04YVZLiiSWPc/exZ5mKihry96hPOg==',
});
