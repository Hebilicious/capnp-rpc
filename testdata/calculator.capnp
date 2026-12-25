@0xf97b890529b685eb;

interface Calculator {
  evaluate @0 (expression :Expression) -> (value :Value);
  defFunction @1 (paramCount :UInt32, body :Expression) -> (func :Function);
  getOperator @2 (op :Operator) -> (func :Function);
  getWrapped @3 (expression :Expression) -> (wrapped :WrappedValue);

  struct Expression {
    union {
      literal @0 :Float64;
      previousResult @1 :Value;
      parameter @2 :UInt32;
      call :group {
        function @3 :Function;
        params @4 :List(Expression);
      }
    }
  }

  struct WrappedValue {
    label @0 :Text;
    value @1 :Value;
  }

  interface Value {
    read @0 () -> (value :Float64);
  }

  interface Function {
    call @0 (params :List(Float64)) -> (value :Float64);
  }

  enum Operator {
    add @0;
    subtract @1;
    multiply @2;
    divide @3;
  }
}
