import type { Types } from 'mongoose';
import { Store, type IStore } from '../models/Store.js';
import { User } from '../models/User.js';
import { toSlug } from './slug.js';

/**
 * Ensures an active Store Manager always has an associated Store document.
 * Prevents approved managers from seeing an empty dashboard with no store or orders.
 */
export async function ensureManagerStore(managerId: string | Types.ObjectId): Promise<IStore | null> {
  const existing = await Store.findOne({ manager: managerId });
  if (existing) return existing;

  const manager = await User.findById(managerId).select('name role status storeName');
  if (!manager || manager.role !== 'manager' || manager.status !== 'active') {
    return null;
  }

  const name = manager.storeName?.trim() || `${manager.name}'s Store`;
  const slug = `${toSlug(name)}-${Date.now().toString(36)}`;
  const created = await Store.create({
    name,
    slug,
    manager: manager._id,
    description: '',
    address: 'Address not set yet',
    contact: '',
    logo: '',
    status: 'active',
  });

  if (!manager.storeName) {
    manager.storeName = created.name;
    await manager.save();
  }

  return created;
}
