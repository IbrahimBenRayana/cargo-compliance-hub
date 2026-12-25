import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error']
    // An error can hold a whole customer record, and what settleRestore prints is kept.
    : process.env.PRISMA_LOG === 'off' ? [] : ['error'],
});
