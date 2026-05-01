import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcrypt';
import { randomBytes, createCipheriv } from 'node:crypto';

const prisma = new PrismaClient();

const SALT_ROUNDS = 12;
const DEFAULT_PASSWORD = 'password123';

function seedEncrypt(plaintext: string): string {
  const keyHex = process.env.ENCRYPTION_KEY;
  if (!keyHex) {
    throw new Error('ENCRYPTION_KEY environment variable is required for seeding');
  }
  const key = Buffer.from(keyHex, 'hex');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
}

async function main() {
  console.log('🌱 Starting database seed...');

  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, SALT_ROUNDS);

  // --- Users ---
  console.log('Creating users...');

  const adminUser = await prisma.user.upsert({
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

  console.log('  ✓ Created 3 users (1 admin, 2 members)');

  // --- Authors ---
  console.log('Creating authors...');

  await prisma.author.upsert({
    where: { username_platform: { username: 'octocat', platform: 'github' } },
    update: {},
    create: {
      username: 'octocat',
      platform: 'github',
      displayName: 'The Octocat',
      commentCount: 0,
    },
  });

  await prisma.author.upsert({
    where: { username_platform: { username: 'tanuki', platform: 'gitlab' } },
    update: {},
    create: {
      username: 'tanuki',
      platform: 'gitlab',
      displayName: 'GitLab Tanuki',
      commentCount: 0,
    },
  });

  console.log('  ✓ Created 2 authors');

  // --- Tags (replacing guideline sets) ---
  console.log('Creating tags...');

  await prisma.tag.upsert({
    where: { name: 'CSS' },
    update: {},
    create: { name: 'CSS' },
  });

  await prisma.tag.upsert({
    where: { name: 'JavaScript' },
    update: {},
    create: { name: 'JavaScript' },
  });

  await prisma.tag.upsert({
    where: { name: 'Python' },
    update: {},
    create: { name: 'Python' },
  });

  console.log('  ✓ Created 3 tags (CSS, JavaScript, Python)');

  // --- AI Model Configs ---
  console.log('Creating AI model configs...');

  await prisma.aIModelConfig.upsert({
    where: {
      userId_usageType_isActive: {
        userId: adminUser.id,
        usageType: 'embedding',
        isActive: true,
      },
    },
    update: {},
    create: {
      providerName: 'gemini',
      modelId: 'text-embedding-004',
      encryptedKey: seedEncrypt('sample-gemini-api-key-for-dev'),
      usageType: 'embedding',
      isActive: true,
      userId: adminUser.id,
    },
  });

  await prisma.aIModelConfig.upsert({
    where: {
      userId_usageType_isActive: {
        userId: adminUser.id,
        usageType: 'processing',
        isActive: true,
      },
    },
    update: {},
    create: {
      providerName: 'openrouter',
      modelId: 'google/gemini-2.0-flash-exp:free',
      encryptedKey: seedEncrypt('sample-openrouter-api-key-for-dev'),
      usageType: 'processing',
      isActive: true,
      userId: adminUser.id,
    },
  });

  console.log('  ✓ Created 2 AI model configs for admin user');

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
