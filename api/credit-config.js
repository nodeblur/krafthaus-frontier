const { json, asString } = require("../lib/http");

const DEFAULT_CHECKOUT_LINKS = Object.freeze({
  one: "https://buy.stripe.com/4gMfZgauL14089g6C6bsc03",
  five: "https://buy.stripe.com/dRm4gy7izdQM75c6C6bsc06",
  ten: "https://buy.stripe.com/14AeVceL16ok2OW3pUbsc07",
});

function readCheckoutUrl(value, fallback = "") {
  const raw = asString(value).replace(/^["']|["']$/g, "");
  if (!raw) return fallback;
  return raw;
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const checkoutOne = readCheckoutUrl(
    process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_1KPI,
    DEFAULT_CHECKOUT_LINKS.one
  );
  const checkoutFive = readCheckoutUrl(
    process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_5KPI,
    DEFAULT_CHECKOUT_LINKS.five
  );
  const checkoutTen = readCheckoutUrl(
    process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_10KPI,
    DEFAULT_CHECKOUT_LINKS.ten
  );

  return json(res, 200, {
    ok: true,
    plans: {
      one: {
        credits: 1,
        amount_usd: 100,
        checkout_url: checkoutOne,
      },
      five: {
        credits: 5,
        amount_usd: 450,
        checkout_url: checkoutFive,
      },
      ten: {
        credits: 10,
        amount_usd: 850,
        checkout_url: checkoutTen,
      },
    },
  });
};
