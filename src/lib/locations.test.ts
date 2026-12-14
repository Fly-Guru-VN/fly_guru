import assert from "node:assert/strict";
import test from "node:test";
import { isSchoolLocation, LOCATION_LABELS, locationOfTag, SCHOOL_LOCATIONS } from "./locations";

test("точка по метке: phuquoc* = Фукуок, остальное и пустое = Нячанг", () => {
  assert.equal(locationOfTag("phuquoc-banner"), "phuquoc");
  assert.equal(locationOfTag(" PhuQuoc-Flyer "), "phuquoc");
  assert.equal(locationOfTag("phuquoc"), "phuquoc");
  assert.equal(locationOfTag("facebook-ads"), "nhatrang");
  assert.equal(locationOfTag("instagram"), "nhatrang");
  assert.equal(locationOfTag(""), "nhatrang");
  assert.equal(locationOfTag(null), "nhatrang");
  assert.equal(locationOfTag(undefined), "nhatrang");
});

test("точка из формы принимается только из списка", () => {
  for (const loc of SCHOOL_LOCATIONS) assert.ok(isSchoolLocation(loc));
  for (const bad of ["", "all", "Nhatrang", "phu quoc", null, undefined, 1]) {
    assert.equal(isSchoolLocation(bad), false, String(bad));
  }
});

test("у каждой точки есть название", () => {
  assert.deepEqual(Object.keys(LOCATION_LABELS).sort(), [...SCHOOL_LOCATIONS].sort());
});
