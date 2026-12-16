// What a payout account looks like once it leaves the backend.
//
// The full account number and the Paystack recipient code never go out: the
// owner already knows the number, and the recipient code is a transfer
// destination. Both the vendor and the buyer payout accounts use this shape,
// and the session payload (`GET /auth/me`) carries it, so clients read the
// account from the session instead of asking a separate endpoint.
//
// `null` means "checked, none on file". Callers that could not check leave the
// field out, which clients read as "unknown", not "none".
export function presentPayout(payout) {
  if (!payout?.recipientCode) return null;
  return {
    bankCode: payout.bankCode,
    bankName: payout.bankName,
    accountNumberMasked: `******${String(payout.accountNumber).slice(-4)}`,
    accountName: payout.accountName,
    verifiedAt: payout.verifiedAt,
  };
}
