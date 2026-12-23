// The Marrow packages this installer pins into hooks, MCP configuration and request headers.
// This is the only place they are set: a release changes the MCP version, source SHA and
// integrity here together (and the SDK pair together), and the tests read them from here.
//
// The MCP pin is @getmarrow/mcp 3.9.134, the release commit marrow-mcp d6ac3d01. The integrity is the
// sha512 of that release's packed tarball (verified against published @getmarrow/mcp@3.9.134 on npm),
// and the source SHA is the release commit. The nine files in test/fixtures/mcp-3.9.134 are
// dist/ of the same tarball, byte for byte, and MANIFEST.json there records them. The SDK pin is
// @getmarrow/sdk 3.9.1 (verified against published @getmarrow/sdk@3.9.1 on npm).
// THE RELEASE CHAIN MUST RE-VERIFY THIS PIN
// AGAINST THE PUBLISHED @getmarrow/mcp@3.9.134 TARBALL BEFORE THIS INSTALLER IS PUBLISHED, and
// change the source SHA and integrity here if the published tarball differs. The same goes for the
// published @getmarrow/sdk@3.9.1 tarball and SDK_ADAPTER_INTEGRITY.
module.exports = Object.freeze({
  MCP_ADAPTER_VERSION: '3.9.134',
  MCP_ADAPTER_SOURCE_SHA: 'd6ac3d01dc7cffb97212d2e07609da3e0f291b04',
  MCP_ADAPTER_INTEGRITY: 'sha512-gT0iqYJTTTnYdA5xC3VeDdNBwFTDQIoZMztUplzgbMtHjtESSanNf+3YhoPOsm6o1zkL887i1EONwfkwS1PftQ==',
  // The first MCP version that ships the host-approval hook entrypoints
  // (claude-permission-request-hook, cursor-context-hook, gemini-context-hook) and reads Cursor's
  // shell/MCP execution events and Gemini's BeforeAgent prompt. The installer writes the
  // host-approval hook layout only when the MCP version it pins (or a registry-verified newer
  // one) is at or above this; an older target keeps the earlier layout, because its MCP cannot
  // answer those hooks and Cursor shell and MCP calls would then go ungated. Set this to the
  // version the host-approvals MCP is published as when the release re-pins the MCP above.
  MCP_HOST_APPROVAL_HOOKS_SINCE: '3.9.99',
  // The SDK pin, at the backend's parity version. Change version and integrity together.
  SDK_ADAPTER_VERSION: '3.9.1',
  SDK_ADAPTER_INTEGRITY: 'sha512-m+1IJnTW3DaYQ1EUxjTGQ4gq1208vVMNZ+FbifY3xr2WxZpOtAVRSezFxEvfncu9DQj3WQaUxeH19jOk2D0Xuw==',
});
