@0xa239cee241fd489c;

enum Priority {
  low @0;
  medium @1;
  high @2;
}

struct Item {
  default @0 :Text = "def-val";
  class @1 :UInt32 = 7;
  return @2 :Bool = true;
}

struct Box(T) {
  value @0 :T;
}

struct Pair(K, V) {
  key @0 :K;
  val @1 :V;
}

interface Grandparent {
  ping @0 (msg :Text) -> (reply :Text);
}

const defaultItem :Item = (default = "const-item", class = 99, return = false);
const magicBytes :Data = 0x"deadbeef01020304";
const primeList :List(UInt32) = [2, 3, 5, 7, 11];
const defaultPriority :Priority = high;
