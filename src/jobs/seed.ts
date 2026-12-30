import mongoose from 'mongoose';
import { connectDatabase } from '../config/db.js';
import { Category } from '../models/Category.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';
import { hashPassword } from '../utils/auth.js';
import { toSlug } from '../utils/slug.js';

const SEED_CATEGORIES = [
  {
    name: 'Fresh Produce',
    description: 'Farm-fresh greens, herbs, and organic vegetables',
    image:
      'https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=600&q=80',
  },
  {
    name: 'Seasonal Fruits',
    description: 'Sweet orchard-picked fruits and berries',
    image:
      'https://images.unsplash.com/photo-1464965911861-746a04b4bca6?auto=format&fit=crop&w=600&q=80',
  },
  {
    name: 'Dairy & Eggs',
    description: 'Fresh milk, yogurt, cheese, and free-range eggs',
    image:
      'https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=600&q=80',
  },
  {
    name: 'Bakery',
    description: 'Artisan sourdough loaves and baked favorites',
    image:
      'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80',
  },
  {
    name: 'Pantry Staples',
    description: 'Rice, grains, oils, pasta, and everyday spices',
    image:
      'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=600&q=80',
  },
  {
    name: 'Beverages',
    description: 'Cold-pressed juices, teas, and refreshing drinks',
    image:
      'https://images.unsplash.com/photo-1622597467836-f3285f2131b8?auto=format&fit=crop&w=600&q=80',
  },
];

async function seed(): Promise<void> {
  const connected = await connectDatabase();
  if (!connected) {
    console.error('Seed aborted: configure MONGODB_URI in server/.env first.');
    process.exit(1);
  }

  // 1. Initial Admin account (never overwrites an existing Admin)
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  const adminName = process.env.SEED_ADMIN_NAME || 'GreenBasket Admin';

  if (adminEmail && adminPassword) {
    const existingAdmin = await User.findOne({ email: adminEmail });
    if (!existingAdmin) {
      await User.create({
        name: adminName,
        email: adminEmail,
        passwordHash: await hashPassword(adminPassword),
        role: 'admin',
        status: 'active',
        provider: 'local',
      });
      console.log(`Seeded Admin account: ${adminEmail}`);
    } else {
      console.log(`Admin account already exists — skipped overwrite: ${adminEmail}`);
    }
  } else {
    console.log('SEED_ADMIN_EMAIL or SEED_ADMIN_PASSWORD not set — skipped Admin seed.');
  }

  // 2. Optional Demo Customer account (never overwrites an existing account)
  const customerEmail = process.env.SEED_CUSTOMER_EMAIL?.trim().toLowerCase();
  const customerPassword = process.env.SEED_CUSTOMER_PASSWORD;
  if (customerEmail && customerPassword) {
    const existingCustomer = await User.findOne({ email: customerEmail });
    if (!existingCustomer) {
      await User.create({
        name: 'Demo Customer',
        email: customerEmail,
        passwordHash: await hashPassword(customerPassword),
        role: 'customer',
        status: 'active',
        provider: 'local',
      });
      console.log(`Seeded Demo Customer account: ${customerEmail}`);
    } else {
      console.log(`Customer account already exists — skipped overwrite: ${customerEmail}`);
    }
  }

  // 3. Repeatable Grocery Categories
  const categoryMap = new Map<string, { _id: mongoose.Types.ObjectId; name: string }>();
  for (const cat of SEED_CATEGORIES) {
    const slug = toSlug(cat.name);
    const doc = await Category.findOneAndUpdate(
      { slug },
      { $setOnInsert: { name: cat.name, slug, description: cat.description, image: cat.image } },
      { upsert: true, new: true },
    );
    categoryMap.set(cat.name, { _id: doc._id, name: doc.name });
  }
  console.log(`Verified ${categoryMap.size} categories.`);

  // 3. Repeatable Sample Manager & Store (if SEED_MANAGER_EMAIL/PASSWORD provided)
  const managerEmail = process.env.SEED_MANAGER_EMAIL?.trim().toLowerCase();
  const managerPassword = process.env.SEED_MANAGER_PASSWORD;

  if (managerEmail && managerPassword) {
    let manager = await User.findOne({ email: managerEmail });
    if (!manager) {
      manager = await User.create({
        name: 'Green Valley Manager',
        email: managerEmail,
        passwordHash: await hashPassword(managerPassword),
        role: 'manager',
        status: 'active',
        provider: 'local',
        storeName: 'Green Valley Market',
      });
    }

    const store = await Store.findOneAndUpdate(
      { slug: 'green-valley-market' },
      {
        $setOnInsert: {
          name: 'Green Valley Market',
          slug: 'green-valley-market',
          manager: manager._id,
          description: 'Neighborhood organic produce, farm dairy, and pantry essentials.',
          address: 'Road 45, Gulshan 2, Dhaka',
          contact: '+880 1700-111222',
          logo: '',
          status: 'active',
        },
      },
      { upsert: true, new: true },
    );

    const sampleProducts = [
      {
        name: 'Organic Hass Avocados',
        category: 'Fresh Produce',
        description: 'Creamy, ripe Hass avocados sourced from certified organic growers.',
        price: 5.5,
        discountPrice: 4.5,
        unit: '500g (2–3 pcs)',
        stock: 32,
        isFeatured: true,
        images: [
          'https://images.unsplash.com/photo-1523049673857-eb18f1d7b578?auto=format&fit=crop&w=800&q=80',
        ],
      },
      {
        name: 'Farm-Fresh Strawberries',
        category: 'Seasonal Fruits',
        description: 'Sweet, hand-picked strawberries chilled immediately after harvest.',
        price: 4.2,
        discountPrice: 3.6,
        unit: '250g punnet',
        stock: 24,
        isFeatured: true,
        images: [
          'https://images.unsplash.com/photo-1464965911861-746a04b4bca6?auto=format&fit=crop&w=800&q=80',
        ],
      },
      {
        name: 'Artisan Sourdough Loaf',
        category: 'Bakery',
        description: 'Slow-fermented crusty sourdough baked fresh every morning.',
        price: 6.0,
        discountPrice: 5.2,
        unit: '650g loaf',
        stock: 18,
        isFeatured: true,
        images: [
          'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=800&q=80',
        ],
      },
      {
        name: 'Whole Farm Milk',
        category: 'Dairy & Eggs',
        description: 'Pasteurized whole milk from grass-fed local dairy farms.',
        price: 2.8,
        discountPrice: null,
        unit: '1 Liter bottle',
        stock: 40,
        isFeatured: true,
        images: [
          'https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=800&q=80',
        ],
      },
      {
        name: 'Basmati Long Grain Rice',
        category: 'Pantry Staples',
        description: 'Aromatic extra-long grain basmati rice ideal for everyday meals.',
        price: 9.5,
        discountPrice: 8.2,
        unit: '2kg bag',
        stock: 28,
        isFeatured: false,
        images: [
          'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=800&q=80',
        ],
      },
      {
        name: 'Cold-Pressed Orange Juice',
        category: 'Beverages',
        description: '100% pure freshly squeezed orange juice with no added sugar.',
        price: 4.9,
        discountPrice: 3.9,
        unit: '750ml bottle',
        stock: 4,
        isFeatured: false,
        images: [
          'https://images.unsplash.com/photo-1622597467836-f3285f2131b8?auto=format&fit=crop&w=800&q=80',
        ],
      },
    ];

    for (const item of sampleProducts) {
      const cat = categoryMap.get(item.category);
      if (!cat) continue;
      const slug = toSlug(`${item.name}-${store.slug}`);
      await Product.findOneAndUpdate(
        { slug },
        {
          $setOnInsert: {
            name: item.name,
            slug,
            description: item.description,
            images: item.images,
            category: cat._id,
            categoryName: cat.name,
            store: store._id,
            storeName: store.name,
            price: item.price,
            discountPrice: item.discountPrice,
            unit: item.unit,
            stock: item.stock,
            isAvailable: item.stock > 0,
            isFeatured: item.isFeatured,
          },
        },
        { upsert: true },
      );
    }
    console.log('Verified sample store and products.');
  }

  await mongoose.disconnect();
  console.log('Seed completed cleanly.');
}

seed().catch((err) => {
  console.error('Seed error:', err);
  process.exit(1);
});
