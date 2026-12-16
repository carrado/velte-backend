const NG_MOBILE = /^234[789]\d{9}$/;

/** "0801 234 5678", "+234 801 234 5678" and "8012345678" all become
 *  "2348012345678". Null when it is not a Nigerian mobile number. This is the
 *  identity key for a rider, so two buyers typing the same rider's number
 *  differently still land on the same record. */
export function normalizeNgMobile(raw) {
  const digits = String(raw ?? "").replace(/[^\d]/g, "");
  if (!digits) return null;
  let n = digits;
  if (n.startsWith("234")) {
    // already international
  } else if (n.startsWith("0")) {
    n = `234${n.slice(1)}`;
  } else if (n.length === 10) {
    n = `234${n}`;
  } else {
    return null;
  }
  return NG_MOBILE.test(n) ? n : null;
}

/** 2348012345678 -> 08012345678, the way people read and dial it. */
export function displayNgPhone(normalized) {
  const s = String(normalized ?? "");
  return s.startsWith("234") ? `0${s.slice(3)}` : s;
}
