@0xb4f1c9a2e8735d01;

struct Child {
  id @0 :UInt64;
  label @1 :Text;
  active @2 :Bool = true;
  payload @3 :Data;
}

struct InteropMessage {
  boolFalse @0 :Bool;
  boolTrue @1 :Bool;
  boolDefaultTrue @2 :Bool = true;
  int8Val @3 :Int8 = -7;
  uint8Val @4 :UInt8 = 42;
  int16Val @5 :Int16 = -1234;
  uint16Val @6 :UInt16 = 54321;
  int32Val @7 :Int32 = -100000;
  uint32Val @8 :UInt32 = 305419896;
  int64Val @9 :Int64 = -9876543210;
  uint64Val @10 :UInt64 = 1147797409030816545;
  float32Val @11 :Float32 = 3.5;
  float64Val @12 :Float64 = -42.25;
  choice :union {
    empty @13 :Void;
    number @14 :UInt32;
    note @15 :Text;
  }
  textVal @16 :Text;
  dataVal @17 :Data;
  nested @18 :Child;
  voidList @19 :List(Void);
  boolList @20 :List(Bool);
  uint8List @21 :List(UInt8);
  uint16List @22 :List(UInt16);
  uint32List @23 :List(UInt32);
  uint64List @24 :List(UInt64);
  textList @25 :List(Text);
  childList @26 :List(Child);
  largeData @27 :Data;
}
