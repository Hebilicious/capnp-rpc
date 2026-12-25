@0xdf2e9a41c7b83105;

enum Color {
  red @0;
  green @1;
  blue @2;
  amber @3;
}

struct EmptyStruct {}

struct BitStruct {
  flag @0 :Bool = true;
}

struct ByteStruct {
  value @0 :UInt8 = 7;
}

struct TwoByteStruct {
  value @0 :Int16 = -5;
}

struct FourByteStruct {
  value @0 :Float32 = 1.5;
}

struct EightByteStruct {
  value @0 :UInt64 = 99;
}

struct PtrStruct {
  label @0 :Text;
}

struct Child {
  id @0 :UInt64 = 123456789;
  label @1 :Text = "default-child";
  active @2 :Bool = true;
  payload @3 :Data = 0x"0102";
}

struct WireAll {
  bFalse @0 :Bool = false;
  bTrue @1 :Bool = true;
  i8 @2 :Int8 = -42;
  u8 @3 :UInt8 = 200;
  i16 @4 :Int16 = -12345;
  u16 @5 :UInt16 = 54321;
  i32 @6 :Int32 = -987654321;
  u32 @7 :UInt32 = 305419896;
  i64 @8 :Int64 = -9223372036854775000;
  u64 @9 :UInt64 = 18446744073709551000;
  f32 @10 :Float32 = -12.5;
  f64 @11 :Float64 = 3.141592653589793;
  color @12 :Color = blue;
  text @13 :Text = "hello-default";
  data @14 :Data = 0x"deadbeef";
  child @15 :Child;
  empty @16 :EmptyStruct;
  meta :group {
    tag @17 :UInt32 = 99;
    note @18 :Text;
  }
  choice :union {
    none @19 :Void;
    num @20 :Int32;
    label @21 :Text;
    nested :group {
      a @22 :UInt16;
      b @23 :Bool;
    }
  }
  voidList @24 :List(Void);
  boolList @25 :List(Bool);
  int8List @26 :List(Int8);
  uint16List @27 :List(UInt16);
  int32List @28 :List(Int32);
  float32List @29 :List(Float32);
  int64List @30 :List(Int64);
  float64List @31 :List(Float64);
  textList @32 :List(Text);
  dataList @33 :List(Data);
  nestedList @34 :List(List(UInt32));
  childList @35 :List(Child);
  emptyList @36 :List(EmptyStruct);
  bitStructList @37 :List(BitStruct);
  byteStructList @38 :List(ByteStruct);
  twoByteStructList @39 :List(TwoByteStruct);
  fourByteStructList @40 :List(FourByteStruct);
  eightByteStructList @41 :List(EightByteStruct);
  ptrStructList @42 :List(PtrStruct);
}

struct EvolveV1 {
  a @0 :UInt32 = 10;
  name @1 :Text;
}

struct EvolveV2 {
  a @0 :UInt32 = 10;
  name @1 :Text;
  b @2 :Int64 = -777;
  flag @3 :Bool = true;
  extra @4 :Text;
}

struct Box(T) {
  value @0 :T;
}

annotation docTag(struct, field, interface, method) :Text;

const answer :UInt32 = 42;
const greeting :Text = "capnp-typescript";

interface BaseIface {
  ping @0 (msg :Text) -> (reply :Text);
}

interface SubIface extends(BaseIface) $docTag("sub") {
  wrap @0 [T] (item :T) -> (boxed :Box(T));
}
