import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcrypt';
import { DEFAULT_INIT_PROMPT } from '../src/mcp/initTool.js';

const prisma = new PrismaClient();

const SALT_ROUNDS = 12;
const DEFAULT_PASSWORD = 'password123';

async function main() {
  console.log('🌱 Starting database seed...');

  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, SALT_ROUNDS);

  // --- Users ---
  console.log('Creating users...');

  await prisma.user.upsert({
    where: { email: 'admin@example.com' },
    update: {},
    create: {
      email: 'admin@example.com',
      name: 'Admin User',
      role: 'admin',
      passwordHash,
      isActive: true,
    },
  });

  await prisma.user.upsert({
    where: { email: 'member1@example.com' },
    update: {},
    create: {
      email: 'member1@example.com',
      name: 'Alice Developer',
      role: 'member',
      passwordHash,
      isActive: true,
    },
  });

  await prisma.user.upsert({
    where: { email: 'member2@example.com' },
    update: {},
    create: {
      email: 'member2@example.com',
      name: 'Bob Reviewer',
      role: 'member',
      passwordHash,
      isActive: true,
    },
  });

  await prisma.user.upsert({
    where: { email: 'guest@example.com' },
    update: {},
    create: {
      email: 'guest@example.com',
      name: 'Guest',
      role: 'guest',
      isActive: true,
    },
  });

  console.log('  ✓ Ensured demo guest and default users');

  // --- Categories (admin-managed review checklist categories) ---
  console.log('Creating categories...');

  const DEFAULT_CATEGORIES = [
    'security',
    'performance',
    'readability',
    'architecture',
    'testing',
    'error-handling',
    'accessibility',
    'other',
  ];

  for (const name of DEFAULT_CATEGORIES) {
    await prisma.category.upsert({
      where: { name },
      update: {},
      create: { name },
    });
  }

  console.log(`  ✓ Ensured ${DEFAULT_CATEGORIES.length} default categories`);

  // AI is turned on by adding Gemini keys on the AI Keys page; the seed
  // creates no pool keys and makes no network calls.

  // --- App Settings (singleton, admin-editable) ---
  console.log('Creating app settings...');

  const existingAppSettings = await prisma.appSettings.findFirst();
  if (!existingAppSettings) {
    await prisma.appSettings.create({
      data: { initPrompt: DEFAULT_INIT_PROMPT },
    });
    console.log('  ✓ Created default app settings');
  } else {
    console.log('  ✓ App settings already exist');
  }

  console.log('\n✅ Seed completed successfully!');
  console.log('   Default login: admin@example.com / password123');
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
