import { PrismaClient } from '@prisma/client';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';

const prisma = new PrismaClient();

function normalizeName(name: string): string {
  return name.trim();
}

/**
 * Lists all categories alphabetically, annotated with how many review
 * checklists currently reference each one (via the FK relation).
 */
export async function listCategories() {
  const categories = await prisma.category.findMany({
    orderBy: { name: 'asc' },
    include: { _count: { select: { checklists: true } } },
  });

  return categories.map((c) => ({
    id: c.id,
    name: c.name,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    checklistCount: c._count.checklists,
  }));
}

export async function createCategory(name: string) {
  const n = normalizeName(name);
  if (!n) throw new ValidationError('Category name is required');

  const existing = await prisma.category.findUnique({ where: { name: n } });
  if (existing) throw new ConflictError(`A category named "${n}" already exists`);

  return prisma.category.create({ data: { name: n } });
}

/**
 * Renames a category. Because checklists reference it by id, the new name is
 * visible everywhere immediately — no cascade needed.
 */
export async function updateCategory(id: string, name: string) {
  const n = normalizeName(name);
  if (!n) throw new ValidationError('Category name is required');

  const existing = await prisma.category.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError('Category not found');

  const dupe = await prisma.category.findUnique({ where: { name: n } });
  if (dupe && dupe.id !== id) {
    throw new ConflictError(`A category named "${n}" already exists`);
  }

  return prisma.category.update({ where: { id }, data: { name: n } });
}

/**
 * Deletes a category. Referencing checklists have their `categoryId` set to
 * null automatically by the `onDelete: SetNull` foreign key, so nothing is
 * orphaned. Category is optional, so this is safe.
 */
export async function deleteCategory(id: string) {
  const existing = await prisma.category.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError('Category not found');

  await prisma.category.delete({ where: { id } });
}
