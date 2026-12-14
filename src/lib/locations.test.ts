import assert from "node:assert/strict";
import test from "node:test";
import {
  isSchoolLocation,
  LOCATION_LABELS,
  locationFieldProps,
  locationOfTag,
  recordLocation,
  SCHOOL_LOCATIONS,
} from "./locations";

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

test("точка записи: у сотрудника с точкой всегда она, без точки только явный выбор", () => {
  assert.equal(recordLocation("phuquoc", "nhatrang"), "phuquoc", "подмена мимо формы не проходит");
  assert.equal(recordLocation("nhatrang", null), "nhatrang");
  assert.equal(recordLocation(null, "phuquoc"), "phuquoc");
  assert.equal(recordLocation(null, "nhatrang"), "nhatrang");
  for (const bad of [null, undefined, "", "all", "hanoi"]) {
    assert.equal(recordLocation(null, bad), null, String(bad));
  }
});

test("поле точки: у сотрудника с точкой скрыто, СММ заранее Нячанг, админу пусто", () => {
  assert.deepEqual(locationFieldProps({ role: "instructor", location: "phuquoc" }), {
    staffLocation: "phuquoc",
    defaultValue: null,
  });
  assert.deepEqual(locationFieldProps({ role: "smm", location: null }), {
    staffLocation: null,
    defaultValue: "nhatrang",
  });
  assert.deepEqual(locationFieldProps({ role: "admin", location: null }), {
    staffLocation: null,
    defaultValue: null,
  });
});
