// Add new apps here. `file` is the R2 object key in the DOWNLOADS bucket.
export const PRODUCTS = {
  igroup: {
    name: 'iGroup',
    price: '10.00',
    currency: 'GBP',
    interval: 'year',
    planEnv: 'PAYPAL_PLAN_IGROUP',   // PayPal billing plan id, created with scripts/create-plan.mjs
    file: 'igroup/iGroup.dmg',
    filename: 'iGroup.dmg',
  },
};

export const GRACE_DAYS = 7;          // keep working this long after a failed renewal
export const MAX_DEVICES = 5;         // activations kept per licence
export const VERIFY_AMOUNT = { currency: 'GBP', value: '1.00' };
