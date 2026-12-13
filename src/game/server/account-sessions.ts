import { Collection } from "../../utils/collection";

/** Keeps one in-process owner for an account until its final save succeeds. */
export class AccountSessions<T extends object> {
  private owners = new Collection<number, T>();

  public claim(id: number, owner: T): boolean {
    if (!Number.isSafeInteger(id) || id <= 0 || this.owners.has(id)) return false;
    this.owners.set(id, owner);
    return true;
  }

  public release(id: number, owner: T): void {
    if (this.owners.get(id) === owner) this.owners.delete(id);
  }
}
