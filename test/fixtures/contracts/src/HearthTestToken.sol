// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// A minimal token for Hearth's tests: Transfer events, an immutable, a custom error and a revert reason.
contract HearthTestToken {
    event Transfer(address indexed from, address indexed to, uint256 value);

    error NotEnough(uint256 available, uint256 wanted);

    string public constant name = "Hearth Test Token";
    string public constant symbol = "HTT";
    uint8 public constant decimals = 18;
    address public immutable minter;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;

    constructor(uint256 supply) {
        minter = msg.sender;
        balanceOf[msg.sender] = supply;
        totalSupply = supply;
        emit Transfer(address(0), msg.sender, supply);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        uint256 available = balanceOf[msg.sender];
        if (available < value) revert NotEnough(available, value);
        balanceOf[msg.sender] = available - value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }

    function mint(address to, uint256 value) external {
        require(msg.sender == minter, "only the minter");
        balanceOf[to] += value;
        totalSupply += value;
        emit Transfer(address(0), to, value);
    }
}

/// Calls the token, so a transaction has an internal call that fails.
contract HearthTestCaller {
    function overspend(HearthTestToken token) external {
        token.transfer(address(1), type(uint256).max);
    }
}

/// Creates tokens, so there are contracts that no transaction created directly.
contract HearthTestFactory {
    function create(uint256 supply) external returns (HearthTestToken token) {
        token = new HearthTestToken(supply);
    }

    /// Creates a token and fails afterwards, which undoes the creation.
    function createAndFail(uint256 supply) external {
        new HearthTestToken(supply);
        revert("undone");
    }

    /// Keeps one token; the second one is created in a call that fails and is caught.
    function createTwice(uint256 supply) external returns (HearthTestToken kept) {
        kept = new HearthTestToken(supply);
        try this.createAndFail(supply) {} catch {}
    }
}

/// Ether that stays locked until a date: calls whose answer depends on the block time.
contract HearthTestLock {
    event Withdrawn(address indexed owner, uint256 amount);

    error StillLocked(uint256 time, uint256 unlockTime);

    address payable public immutable owner;
    uint256 public immutable unlockTime;

    constructor(uint256 unlockTime_) payable {
        owner = payable(msg.sender);
        unlockTime = unlockTime_;
    }

    function secondsLeft() external view returns (uint256) {
        return block.timestamp < unlockTime ? unlockTime - block.timestamp : 0;
    }

    function withdraw() external returns (uint256 amount) {
        if (block.timestamp < unlockTime) revert StillLocked(block.timestamp, unlockTime);
        amount = address(this).balance;
        owner.transfer(amount);
        emit Withdrawn(owner, amount);
    }
}

/// A library with an external function: deployed on its own, its code starts with its own address.
library HearthTestLib {
    function twice(uint256 value) external pure returns (uint256) {
        return 2 * value;
    }
}

/// State of every kind the storage view decodes: packed values, an enum, a struct, strings, an array, a mapping.
contract HearthTestStore {
    enum Mode { Off, On, Paused }

    struct Span {
        uint64 start;
        uint64 end;
        address keeper;
    }

    uint8 public small = 7;
    bool public flag = true;
    address public owner;
    Mode public mode = Mode.On;
    int16 public delta = -3;
    bytes4 public tag = 0xdeadbeef;
    string public shortText = "short";
    string public longText = "a text longer than thirty-one bytes, so it lives in slots of its own";
    Span public span;
    uint256[] public list;
    mapping(address => uint256) public points;

    constructor() {
        owner = msg.sender;
        span = Span(1, 2, msg.sender);
        list.push(10);
        list.push(20);
        points[msg.sender] = 5;
    }
}
