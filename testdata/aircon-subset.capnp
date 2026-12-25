@0x8bca19fc887cf0e0;

enum AcidCatCallFailureKind {
  cancelled @0;
  unknownCapability @1;
  unavailable @2;
  invalidInput @3;
  unauthenticated @4;
  forbidden @5;
  rateLimited @6;
  internal @7;
}

struct AcidCatCallFailure {
  kind @0 :AcidCatCallFailureKind;
  message @1 :Text;
  hasRetryAfterSeconds @2 :Bool;
  retryAfterSeconds @3 :UInt64;
}

struct AcidCatJsonValue {
  union {
    isNull @0 :Void;
    boolean @1 :Bool;
    number @2 :Float64;
    text @3 :Text;
    array @4 :List(AcidCatJsonValue);
    object @5 :List(AcidCatJsonEntry);
  }
}

struct AcidCatJsonEntry {
  key @0 :Text;
  value @1 :AcidCatJsonValue;
}

enum Alert {
  filter @0;
  frost @1;
}

enum FanSpeed {
  auto @0;
  low @1;
  medium @2;
  high @3;
}

enum Mode {
  cool @0;
  heat @1;
  dry @2;
  fan @3;
  auto @4;
}

struct Status {
  fan @0 :FanSpeed;
  mode @1 :Mode;
  power @2 :Bool;
  roomCelsius @3 :Float64;
  targetCelsius @4 :Float64;
  alerts @5 :List(Alert);
  timestamps @6 :List(Int64);
}

struct StatusOutcome {
  union {
    value @0 :Status;
    callFailure @1 :AcidCatCallFailure;
  }
}

interface AcidCatSubscriptionHandle {
  cancel @0 () -> ();
}

interface AirconStatusCall {
  wait @0 () -> (outcome :StatusOutcome, negative :Bool);
  cancel @1 () -> ();
}

interface AirconService {
  getStatus @0 () -> (call :AirconStatusCall);
  subscribe @1 () -> (handle :AcidCatSubscriptionHandle);
}
