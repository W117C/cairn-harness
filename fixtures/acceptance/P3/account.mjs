export class Account {
  constructor(balance = 10, { maybeYield = async () => {} } = {}) {
    this.balance = balance;
    this.maybeYield = maybeYield;
    this.events = [];
  }

  async withdraw(amount) {
    if (amount <= 0) throw new Error("amount must be positive");
    if (this.balance < amount) {
      throw new Error("insufficient funds");
    }
    // Deterministic interleave hook exposing TOCTOU double-debit race
    await this.maybeYield();
    this.balance -= amount;
    this.events.push({ type: "debit", amount, balanceAfter: this.balance });
    return this.balance;
  }
}
