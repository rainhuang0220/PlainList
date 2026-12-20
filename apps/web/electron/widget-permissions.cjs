// Only PlainList's own top frame can register a panel after probing its marker.
// Start closed, and forget the origin on panel close, reload or loss of identity.
function createWidgetPermissions() {
  let focusOrigin = null;

  function setFocusOrigin(value) {
    focusOrigin = null;
    if (value === null) return;
    const url = new URL(value);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        !['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
      throw new Error('Expected local Focus Bay origin');
    }
    focusOrigin = value;
  }

  function allows(permission, url, details) {
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') return true;
    if (!focusOrigin || permission !== 'media' || details?.isMainFrame === true) return false;
    try {
      if (new URL(url).origin !== focusOrigin) return false;
    } catch {
      return false;
    }
    if (details?.mediaTypes) return details.mediaTypes.length === 1 && details.mediaTypes[0] === 'video';
    return details?.mediaType === 'video';
  }

  return { setFocusOrigin, allows };
}
module.exports = { createWidgetPermissions };
