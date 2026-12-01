import { JsonStore } from './store';


export interface Cipher {
  available(): boolean;
  encrypt(plain: string): string; 
  decrypt(b64: string): string;
}






export class Vault {
  private store: JsonStore<{ secrets: Record<string, string> }>;

  constructor(file: string, private cipher: Cipher) {
    this.store = new JsonStore(file, { secrets: {} });
  }

  set(id: string, secret: string): void {
    if (!this.cipher.available()) {
      throw new Error('Chiffrement système indisponible : la clé ne sera pas enregistrée en clair.');
    }
    this.store.update((d) => {
      d.secrets[id] = this.cipher.encrypt(secret);
    });
  }

  get(id: string): string | null {
    const raw = this.store.get().secrets[id];
    if (!raw) return null;
    try {
      return this.cipher.decrypt(raw);
    } catch {
      return null;
    }
  }

  has(id: string): boolean {
    return id in this.store.get().secrets;
  }

  delete(id: string): void {
    this.store.update((d) => {
      delete d.secrets[id];
    });
  }
}
