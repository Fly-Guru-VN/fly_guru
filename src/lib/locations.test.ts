import assert from "node:assert/strict";
import test from "node:test";
import {
  isSchoolLocation,
  LOCATION_LABELS,
  locationFieldProps,
  locationOfTag,
  recordLocation,
  SCHOOL_LOCATIONS,
  withLocation,
  atLocation,
  rowLocation,
  hasVenueShare,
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
    fixed: null,
  });
  assert.deepEqual(locationFieldProps({ role: "smm", location: null }), {
    staffLocation: null,
    defaultValue: "nhatrang",
    fixed: null,
  });
  assert.deepEqual(locationFieldProps({ role: "admin", location: null }), {
    staffLocation: null,
    defaultValue: null,
    fixed: null,
  });
});

test("поле точки: админ в режиме одной точки пишет в неё, своя точка сотрудника важнее", () => {
  assert.deepEqual(locationFieldProps({ role: "admin", location: null }, "phuquoc"), {
    staffLocation: null,
    defaultValue: "phuquoc",
    fixed: "phuquoc",
  });
  assert.deepEqual(locationFieldProps({ role: "instructor", location: "nhatrang" }, "phuquoc"), {
    staffLocation: "nhatrang",
    defaultValue: null,
    fixed: null,
  });
});

test("точки клиента: без повторов, порядок Нячанг, Фукуок, мусор не попадает", () => {
  assert.deepEqual(withLocation([], "phuquoc"), ["phuquoc"]);
  assert.deepEqual(withLocation(["phuquoc"], "nhatrang"), ["nhatrang", "phuquoc"]);
  const both = withLocation(["nhatrang"], "phuquoc");
  assert.equal(withLocation(both, "nhatrang"), both, "повтор не создаёт новый список");
  assert.deepEqual(withLocation(["nhatrang"], "hanoi"), ["nhatrang"]);
  assert.deepEqual(withLocation([], null), []);
});

test("точка строки: без колонки Нячанг, фильтр null отдаёт всё", () => {
  assert.equal(rowLocation({ location: "phuquoc" }), "phuquoc");
  assert.equal(rowLocation({}), "nhatrang");
  assert.equal(rowLocation({ location: "hanoi" }), "nhatrang");
  const rows = [{ id: 1, location: "phuquoc" }, { id: 2, location: "nhatrang" }, { id: 3 }];
  assert.equal(atLocation(rows, null), rows);
  assert.deepEqual(atLocation(rows, "phuquoc").map((r) => r.id), [1]);
  assert.deepEqual(atLocation(rows, "nhatrang").map((r) => r.id), [2, 3]);
});

test("доля площадки: Нячанг и «обе точки» — да, Фукуок — нет", () => {
  assert.equal(hasVenueShare("nhatrang"), true);
  assert.equal(hasVenueShare(null), true);
  assert.equal(hasVenueShare("phuquoc"), false);
});
