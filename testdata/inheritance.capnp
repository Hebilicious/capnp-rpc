@0x8866426e9274b441;

using Common = import "common.capnp";

annotation docTag(struct, field, interface, method) :Text;

struct ChildReq {
  label @0 :Text;
  count @1 :UInt32 = 1;
}

struct ChildRes {
  summary @0 :Text;
  total @1 :UInt64;
}

interface ParentA extends(Common.Grandparent) {
  fromA @0 (x :Int32) -> (y :Int32);
}

interface ParentB extends(Common.Grandparent) {
  fromB @0 (tag :Text) -> (ok :Bool);
}

interface Child extends(ParentA, ParentB) $docTag("diamond-child") {
  namedCall @0 ChildReq -> ChildRes $docTag("named-method");
  makeBox @1 (item :Common.Item) -> (boxed :Common.Box(Common.Item));
}

struct Container {
  textBox @0 :Common.Box(Text);
  itemBox @1 :Common.Box(Common.Item);
  pair @2 :Common.Pair(Text, Common.Item);
  boxList @3 :List(Common.Box(Text));
  priority @4 :Common.Priority = high;
  defaultStruct @5 :Common.Item = .Common.defaultItem;
  anyVal @6 :AnyPointer;
}
