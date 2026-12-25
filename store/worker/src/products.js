// Add new apps here. `file` is the R2 object key in the DOWNLOADS bucket.
// Each product has one or more `plans` (PayPal billing plans). `planEnv` names the Worker variable that holds the
// PayPal plan id (P-...). A product with one plan needs no extra setup on the page; with several, checkout shows a choice.
export const PRODUCTS = {
  igroup: {
    name: 'iGroup',
    currency: 'GBP',
    file: 'igroup/iGroup.dmg',
    filename: 'iGroup.dmg',
    defaultPlan: 'yearly',
    plans: {
      yearly: { price: '10.00', interval: 'year', planEnv: 'PAYPAL_PLAN_IGROUP' },
    },
  },
  pigeon: {
    name: 'Pigeon',
    currency: 'GBP',
    file: 'pigeon/Pigeon.dmg',
    filename: 'Pigeon.dmg',
    freeDownload: true,     // the same app, free to get: without a subscription it can only receive. Sending needs an active licence.
    defaultPlan: 'annual',
    plans: {
      weekly: { price: '5.00', interval: 'week', planEnv: 'PAYPAL_PLAN_PIGEON_WEEKLY' },
      annual: { price: '25.00', interval: 'year', planEnv: 'PAYPAL_PLAN_PIGEON_ANNUAL' },
    },
  },
  maestro: {
    name: 'Maestro Pro',
    retired: true,          // no new purchases (sold on Setapp). Keep the entry: existing licences still renew, activate and re-download.
    currency: 'GBP',
    file: 'maestro/Maestro-Pro.dmg',
    filename: 'Maestro-Pro.dmg',
    defaultPlan: 'annual',
    plans: {
      weekly: { price: '9.00', interval: 'week', planEnv: 'PAYPAL_PLAN_MAESTRO_WEEKLY' },
      annual: { price: '99.00', interval: 'year', planEnv: 'PAYPAL_PLAN_MAESTRO_ANNUAL' },
    },
  },
};

// The plan a licence was bought on. Older licences have no plan stored, so they use the product's default.
export function planOf(product, key) {
  const p = PRODUCTS[product];
  if (!p) return null;
  const k = p.plans[key] ? key : p.defaultPlan;
  return { key: k, ...p.plans[k] };
}

export const GRACE_DAYS = 7;          // keep working this long after a failed renewal
export const MAX_DEVICES = 5;         // activations kept per licence
export const VERIFY_AMOUNT = { currency: 'GBP', value: '1.00' };
