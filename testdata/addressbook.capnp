@0xc2682c03f1792b52;

struct Person {
  id @0 :UInt32;
  name @1 :Text = "Anonymous";
  email @2 :Text;
  phones @3 :List(PhoneNumber);
  active @8 :Bool = true;
  score @9 :Float64 = 1.5;

  struct PhoneNumber {
    number @0 :Text;
    type @1 :Type = mobile;

    enum Type {
      mobile @0;
      home @1;
      work @2;
    }
  }

  employment :union {
    unemployed @4 :Void;
    employer @5 :Text;
    school @6 :Text;
    selfEmployed @7 :Void;
  }

  metadata :group {
    createdAt @10 :Int64 = 1700000000;
    note @11 :Text = "none";
  }
}

struct AddressBook {
  people @0 :List(Person);
}
