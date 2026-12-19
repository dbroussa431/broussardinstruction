/**
 * BSA Payment Configuration
 * =============================================================
 * Loaded as a classic <script> before any ES modules so that
 * window.BSA_PAY_CONFIG is available synchronously.
 *
 * SECURITY NOTE:
 * This file is served to every browser that loads purchase.html.
 * Do NOT place Firebase service account keys, admin secrets, or
 * anything that should stay server-side in this file.
 *
 * The Cloud Function endpoints below must enforce their own
 * Firebase Auth token validation server-side — exposure of the
 * URL alone does not grant access if the functions are properly
 * secured.
 *
 * EDITING GUIDE:
 *   coursePrice       — numeric dollar amount, no $ sign (e.g. 150)
 *                       (DISPLAY + student record only — the actual amount
 *                        charged is fixed inside the PayPal payment link)
 *   currency          — ISO 4217 code (e.g. "USD")
 *   manualPayPalMeUrl — your PayPal business payment link (amount baked in)
 *   createOrderUrl    — Cloud Function for PayPal order creation
 *   captureOrderUrl   — Cloud Function for PayPal order capture
 *   checkoutMode      — "manual"   : student pays with the PayPal link, fills
 *                                    in a short form, you send the code after
 *                                    you SEE the money in PayPal. (SAFE DEFAULT)
 *                       "verified" : on-page Pay buttons; the server confirms
 *                                    the money with PayPal, then shows the code.
 *                       "verified" only turns on when payPalEnv is "live" AND
 *                       a real LIVE client ID is pasted below. Otherwise the
 *                       page quietly stays in "manual". A sandbox ID can never
 *                       hand out access again.
 * =============================================================
 */

(function () {
  "use strict";

  /** @type {number} Course price in dollars — must be a positive finite number */
  var price = 150;

  // Validate price before exposing it — prevents NaN from reaching Firestore
  if (typeof price !== "number" || !isFinite(price) || price <= 0) {
    console.error("BSA pay-config: coursePrice is invalid. Defaulting to 150.");
    price = 150;
  }

  /**
   * PayPal BUSINESS payment link (PayPal "Payment Link" / ncp checkout).
   * This link type lets buyers pay with PayPal OR a debit/credit card as a
   * guest (no PayPal account required).
   *
   * IMPORTANT: the amount is fixed inside this link on PayPal's side — do
   * NOT append the price to it (that would break the link). To change the
   * price, create a new payment link in your PayPal business dashboard and
   * paste it here, then update `price` above so the displayed amount and
   * the saved student record match what the link charges.
   */
  var paymentLinkUrl = "https://www.paypal.com/ncp/payment/DW3LDEGKBE85J";

  /**
   * PayPal JavaScript SDK Client ID (PUBLIC — safe to expose in the browser).
   * Only used when checkoutMode is "verified".
   *
   * The old SANDBOX client ID was removed on purpose — it is what let a test
   * payment create a real access code. To turn on instant checkout:
   *   developer.paypal.com → switch to LIVE → "BSA WEBSITE" app → copy the
   *   LIVE Client ID → paste below → set checkoutMode to "verified".
   * The server functions must use the SAME live app's Client ID + Secret.
   *
   * NEVER put the Secret key here — the browser never needs it.
   */
  var payPalClientId = "PASTE_LIVE_CLIENT_ID_HERE";
  var payPalEnv = "live";          // real money only
  var checkoutMode = "manual";     // "manual" (safe default) or "verified"

  var liveReady =
    payPalEnv === "live" &&
    typeof payPalClientId === "string" &&
    payPalClientId.length > 20 &&
    payPalClientId.indexOf("PASTE_") !== 0;
  if (checkoutMode === "verified" && !liveReady) {
    console.warn("BSA pay-config: live PayPal not configured — using manual checkout.");
    checkoutMode = "manual";
  }

  window.BSA_PAY_CONFIG = Object.freeze({

    /** Human-readable course name shown on purchase page */
    courseName: "Broussard Shooting Academy",

    /** Course price in dollars (numeric, no currency symbol) */
    coursePrice: price,

    /** ISO 4217 currency code */
    currency: "USD",

    /** Contact email shown to students who need help */
    supportEmail: "BroussardShootingAcademy@protonmail.com",

    /** Contact phone shown to students who need help */
    supportPhone: "504-289-6605",

    /**
     * PayPal business payment link (amount baked in on PayPal's side).
     * Supports card/guest checkout as well as PayPal balance.
     * NOTE: This URL is visible in page source to any visitor — expected
     * and safe for a hosted PayPal payment link.
     */
    manualPayPalMeUrl: paymentLinkUrl,

    /** PayPal SDK Client ID (public) — used for the on-page Pay buttons. */
    payPalClientId: payPalClientId,

    /** Always "live" now. */
    payPalEnv: payPalEnv,

    /** "manual" or "verified" (see EDITING GUIDE at top). */
    checkoutMode: checkoutMode,

    /** Cloud Function that saves the "I paid / enroll me" form. */
    purchaseRequestUrl: "https://us-central1-bsa-training-admin.cloudfunctions.net/submitPurchaseRequest",

    /**
     * Firebase Cloud Function: creates a PayPal order (server sets the price).
     * Used in "verified" mode.
     */
    createOrderUrl: "https://us-central1-bsa-training-admin.cloudfunctions.net/createPayPalOrder",

    /**
     * Firebase Cloud Function: captures the payment, confirms $150 with
     * PayPal, THEN creates the access code. Used in "verified" mode.
     */
    captureOrderUrl: "https://us-central1-bsa-training-admin.cloudfunctions.net/capturePayPalOrder",

    /** Environment flag. */
    env: "production"

  });

})();
