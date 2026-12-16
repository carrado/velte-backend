// Velte commission + Paystack gross-up. Source of truth for what the buyer is
// charged on the public pay page. Mirrors the frontend reference implementation
// (velte: src/lib/commission.ts) and the policy in velte docs/commission-fees.md.
//
// Model: buyer pays  total = productPrice (X) + commission (C) + paystackFee (F).
// The transaction routes C to Velte's main account (transaction_charge) and the
// fee to the seller's subaccount (bearer: "subaccount"); because the total is
// grossed up, the seller still nets the full product price X.

// Paystack (Nigeria, local cards/transfer). Keep in sync with the live contract.
const PAYSTACK_RATE = 0.015;
const PAYSTACK_FLAT = 100;
const PAYSTACK_FLAT_WAIVER = 2500; // flat ₦100 is waived when total < this
const PAYSTACK_CAP = 2000; // Paystack fee never exceeds this

/**
 * Velte's flat commission for a given product price (NGN).
 * See docs/commission-fees.md §2.
 * @param {number} price
 * @returns {number}
 */
export function commissionForPrice(price) {
  if (price <= 0) return 0;
  if (price < 10_000) return 300;
  if (price <= 20_000) return 500;
  if (price <= 50_000) return 700;
  if (price <= 100_000) return 1_000;
  if (price <= 500_000) return 2_000;
  if (price <= 1_000_000) return 4_000;
  return 5_000;
}

/**
 * Gross up the product price so that, after Paystack takes its cut, the seller
 * receives the full product price and Velte keeps its full commission — with the
 * buyer covering Paystack's fee. See docs/commission-fees.md §3.
 *
 * @param {number} productPrice  Agreed product price (X), in NGN.
 * @returns {{ productPrice: number, commission: number, paystackFee: number, serviceFee: number, total: number }}
 */
export function computeCharge(productPrice, passThrough = 0) {
  const x = Math.max(0, Math.round(Number(productPrice) || 0));
  // Money that passes through to a third party — a logistics firm's delivery
  // fee. It carries no Velte commission (the commission band is set by the
  // product price alone), but it IS part of what Paystack charges the buyer
  // on, so the gross-up covers it too: the firm nets exactly its fee and the
  // buyer, not Velte, bears Paystack's cut of it.
  const pass = Math.max(0, Math.round(Number(passThrough) || 0));
  const commission = commissionForPrice(x);
  const net = x + pass; // what must survive Paystack's cut, before commission

  // Standard regime: Paystack charges rate% + flat ₦100.
  let total = (net + commission + PAYSTACK_FLAT) / (1 - PAYSTACK_RATE);

  // Under the waiver threshold Paystack drops the flat fee — re-solve without it.
  if (total < PAYSTACK_FLAT_WAIVER) {
    total = (net + commission) / (1 - PAYSTACK_RATE);
  }

  let paystackFee = total - net - commission;

  // Cap: the fee is fixed at the cap and the total is simply net + C + cap.
  if (paystackFee > PAYSTACK_CAP) {
    paystackFee = PAYSTACK_CAP;
    total = net + commission + PAYSTACK_CAP;
  }

  // Charge whole naira — round up so seller + commission stay whole.
  total = Math.ceil(total);
  paystackFee = total - net - commission;

  return {
    productPrice: x,
    deliveryFee: pass,
    commission,
    paystackFee,
    serviceFee: commission + paystackFee, // = total - x - deliveryFee
    total,
  };
}

/**
 * What a vendor is charged to fund a gig bounty.
 *
 * The buyer receives the listed bounty in full. There is no Velte commission
 * on a gig. The charge is grossed up by Paystack's collection fee only, using
 * the same rate, flat fee, waiver and cap as computeCharge.
 *
 * @param {number} bountyNaira Listed bounty, in NGN.
 * @returns {{ bounty: number, paystackFee: number, total: number }}
 */
export function grossUpPaystack(bountyNaira) {
  const bounty = Math.max(0, Math.round(Number(bountyNaira) || 0));
  if (bounty <= 0) return { bounty: 0, paystackFee: 0, total: 0 };

  let total = (bounty + PAYSTACK_FLAT) / (1 - PAYSTACK_RATE);
  if (total < PAYSTACK_FLAT_WAIVER) {
    total = bounty / (1 - PAYSTACK_RATE);
  }

  let paystackFee = total - bounty;
  if (paystackFee > PAYSTACK_CAP) {
    paystackFee = PAYSTACK_CAP;
    total = bounty + PAYSTACK_CAP;
  }

  total = Math.ceil(total);
  paystackFee = total - bounty;
  return { bounty, paystackFee, total };
}
