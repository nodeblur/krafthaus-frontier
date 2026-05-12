const assert = require("node:assert/strict");
const {
  clerkUserMatchesEmail,
  readEmailAddressesFromClerkPayload,
  selectClerkUserByEmail,
} = require("../lib/workspace-credits");

const targetUser = {
  id: "user_target",
  primary_email_address_id: "email_target",
  email_addresses: [
    {
      id: "email_target",
      email_address: "streamartv@gmail.com",
      verification: { status: "verified" },
    },
  ],
};

const wrongUser = {
  id: "user_wrong",
  primary_email_address_id: "email_wrong",
  email_addresses: [
    {
      id: "email_wrong",
      email_address: "enhetinlog@gmail.com",
      verification: { status: "verified" },
    },
  ],
};

assert.deepEqual(readEmailAddressesFromClerkPayload(targetUser), ["streamartv@gmail.com"]);
assert.equal(clerkUserMatchesEmail(targetUser, "STREAMARTV@gmail.com"), true);
assert.equal(clerkUserMatchesEmail(wrongUser, "streamartv@gmail.com"), false);
assert.equal(selectClerkUserByEmail([wrongUser, targetUser], "streamartv@gmail.com"), targetUser);
assert.equal(selectClerkUserByEmail({ data: [wrongUser] }, "streamartv@gmail.com"), null);

console.log("PASS workspace-credit-regression case=email-search-requires-exact-clerk-email-match");
