import { strict as assert } from "node:assert";
import { deleteApp, getApp, getApps, initializeApp } from "firebase-admin/app";
import { initializeTestApp } from "./helpers";

describe("test Admin app initialization", () => {
  it("reuses the default app and leaves named apps alone", async () => {
    const existingApps = getApps();
    const existingDefault = existingApps.find((app) => app.name === "[DEFAULT]");
    const namedApp = initializeApp({ projectId: "w1aw-test" }, "test-named-app");
    try {
      const defaultApp = initializeTestApp();
      if (existingDefault) {
        assert.equal(defaultApp, existingDefault);
      } else {
        assert.equal(defaultApp.options.projectId, "w1aw-test");
      }
      assert.equal(defaultApp, getApp());
      assert.equal(defaultApp, initializeTestApp());
      assert.notEqual(defaultApp, namedApp);
      assert.equal(getApp(namedApp.name), namedApp);
    } finally {
      for (const app of getApps()) {
        if (!existingApps.includes(app)) await deleteApp(app);
      }
    }
  });
});
