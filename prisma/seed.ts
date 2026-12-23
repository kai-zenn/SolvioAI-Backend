import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, UserRole } from '@prisma/client';
import * as argon2 from 'argon2';
import { Pool } from 'pg';

if (
  process.env.NODE_ENV?.toLowerCase() === 'production' &&
  process.env.ALLOW_DEMO_SEED !== 'true'
) {
  throw new Error(
    'Demo seed is disabled in production. Set ALLOW_DEMO_SEED=true only for an intentional demo-data operation.',
  );
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function main() {
  const defaultPasswordHash = await argon2.hash('SolvioDemo123!');

  const users = [
    {
      id: '11111111-1111-4111-8111-111111111101',
      email: 'cs@solvio.local',
      fullName: 'Citra Sales',
      role: UserRole.CUSTOMER_SERVICE,
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      email: 'supervisor@solvio.local',
      fullName: 'Bagus Supervisor',
      role: UserRole.SUPERVISOR,
    },
  ];
  for (const u of users) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: {
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        isActive: true,
      },
      create: { ...u, passwordHash: defaultPasswordHash, isActive: true },
    });
  }

  const customers = [
    {
      id: '22222222-2222-4222-8222-222222222201',
      fullName: 'Andi Pratama',
      phone: '081200000001',
      email: 'andi@example.test',
    },
    {
      id: '22222222-2222-4222-8222-222222222202',
      fullName: 'Siti Lestari',
      phone: '081200000002',
      email: 'siti@example.test',
    },
    {
      id: '22222222-2222-4222-8222-222222222203',
      fullName: 'Rina Wijaya',
      phone: '081200000003',
      email: 'rina@example.test',
    },
  ];
  for (const c of customers) {
    await prisma.customer.upsert({ where: { id: c.id }, update: c, create: c });
  }

  const products = [
    {
      id: '33333333-3333-4333-8333-333333333301',
      sku: 'TABLE-001',
      name: 'Meja Modular A',
      category: 'TABLE',
    },
    {
      id: '33333333-3333-4333-8333-333333333302',
      sku: 'CHAIR-001',
      name: 'Kursi Kerja B',
      category: 'CHAIR',
    },
  ];
  for (const p of products) {
    await prisma.product.upsert({
      where: { id: p.id },
      update: { ...p, isActive: true },
      create: { ...p, isActive: true },
    });
  }

  const components = [
    {
      id: '44444444-4444-4444-8444-444444444401',
      sku: 'LEG-001',
      name: 'Kaki meja',
      requiresTechnician: false,
    },
    {
      id: '44444444-4444-4444-8444-444444444402',
      sku: 'HINGE-002',
      name: 'Engsel pintu',
      requiresTechnician: false,
    },
    {
      id: '44444444-4444-4444-8444-444444444403',
      sku: 'PANEL-TOP-01',
      name: 'Panel atas meja',
      requiresTechnician: true,
    },
    {
      id: '44444444-4444-4444-8444-444444444404',
      sku: 'SCREW-M6',
      name: 'Baut M6',
      requiresTechnician: false,
    },
    {
      id: '44444444-4444-4444-8444-444444444405',
      sku: 'CHAIR-GAS-LIFT',
      name: 'Gas lift kursi',
      requiresTechnician: true,
    },
  ];
  for (const comp of components) {
    await prisma.component.upsert({
      where: { id: comp.id },
      update: { ...comp, isActive: true },
      create: { ...comp, isActive: true },
    });
  }

  const bomItems = [
    {
      productId: '33333333-3333-4333-8333-333333333301',
      componentId: '44444444-4444-4444-8444-444444444401',
      quantityPerProduct: 4,
    },
    {
      productId: '33333333-3333-4333-8333-333333333301',
      componentId: '44444444-4444-4444-8444-444444444402',
      quantityPerProduct: 2,
    },
    {
      productId: '33333333-3333-4333-8333-333333333301',
      componentId: '44444444-4444-4444-8444-444444444403',
      quantityPerProduct: 1,
    },
    {
      productId: '33333333-3333-4333-8333-333333333301',
      componentId: '44444444-4444-4444-8444-444444444404',
      quantityPerProduct: 8,
    },
    {
      productId: '33333333-3333-4333-8333-333333333302',
      componentId: '44444444-4444-4444-8444-444444444405',
      quantityPerProduct: 1,
    },
    {
      productId: '33333333-3333-4333-8333-333333333302',
      componentId: '44444444-4444-4444-8444-444444444404',
      quantityPerProduct: 4,
    },
  ];
  for (const bom of bomItems) {
    await prisma.productComponent.upsert({
      where: {
        productId_componentId: {
          productId: bom.productId,
          componentId: bom.componentId,
        },
      },
      update: { quantityPerProduct: bom.quantityPerProduct, isRequired: true },
      create: { ...bom, isRequired: true },
    });
  }

  const warehouses = [
    {
      id: '55555555-5555-4555-8555-555555555501',
      code: 'WH-JKT-01',
      name: 'Jakarta Selatan',
      serviceAreaCode: 'JKT-SOUTH',
      priority: 1,
    },
    {
      id: '55555555-5555-4555-8555-555555555502',
      code: 'WH-JKT-02',
      name: 'Jakarta Timur',
      serviceAreaCode: 'JKT-EAST',
      priority: 2,
    },
    {
      id: '55555555-5555-4555-8555-555555555503',
      code: 'WH-BDG-01',
      name: 'Bandung',
      serviceAreaCode: 'BDG',
      priority: 3,
    },
  ];
  for (const wh of warehouses) {
    await prisma.warehouse.upsert({
      where: { id: wh.id },
      update: { ...wh, isActive: true },
      create: { ...wh, isActive: true },
    });
  }

  const stocks = [
    {
      warehouseId: '55555555-5555-4555-8555-555555555501',
      componentId: '44444444-4444-4444-8444-444444444401',
      quantityOnHand: 0,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555502',
      componentId: '44444444-4444-4444-8444-444444444401',
      quantityOnHand: 5,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555501',
      componentId: '44444444-4444-4444-8444-444444444402',
      quantityOnHand: 10,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555501',
      componentId: '44444444-4444-4444-8444-444444444403',
      quantityOnHand: 0,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555502',
      componentId: '44444444-4444-4444-8444-444444444403',
      quantityOnHand: 2,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555501',
      componentId: '44444444-4444-4444-8444-444444444404',
      quantityOnHand: 100,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555501',
      componentId: '44444444-4444-4444-8444-444444444405',
      quantityOnHand: 0,
      quantityReserved: 0,
    },
    {
      warehouseId: '55555555-5555-4555-8555-555555555502',
      componentId: '44444444-4444-4444-8444-444444444405',
      quantityOnHand: 0,
      quantityReserved: 0,
    },
  ];
  for (const st of stocks) {
    await prisma.inventoryStock.upsert({
      where: {
        warehouseId_componentId: {
          warehouseId: st.warehouseId,
          componentId: st.componentId,
        },
      },
      update: {
        quantityOnHand: st.quantityOnHand,
        quantityReserved: st.quantityReserved,
      },
      create: st,
    });
  }

  const orders = [
    {
      id: '66666666-6666-4666-8666-666666666601',
      orderNumber: 'ORD-DEMO-001',
      customerId: '22222222-2222-4222-8222-222222222201',
      purchasedAt: new Date('2026-12-01T02:00:00Z'),
      deliveredAt: new Date('2026-12-05T04:00:00Z'),
      serviceAreaCode: 'JKT-SOUTH',
    },
    {
      id: '66666666-6666-4666-8666-666666666602',
      orderNumber: 'ORD-DEMO-002',
      customerId: '22222222-2222-4222-8222-222222222202',
      purchasedAt: new Date('2026-12-02T02:00:00Z'),
      deliveredAt: new Date('2026-12-06T04:00:00Z'),
      serviceAreaCode: 'JKT-SOUTH',
    },
    {
      id: '66666666-6666-4666-8666-666666666603',
      orderNumber: 'ORD-DEMO-003',
      customerId: '22222222-2222-4222-8222-222222222203',
      purchasedAt: new Date('2025-12-10T02:00:00Z'),
      deliveredAt: new Date('2025-12-14T04:00:00Z'),
      serviceAreaCode: 'JKT-EAST',
    },
  ];
  for (const ord of orders) {
    await prisma.order.upsert({
      where: { id: ord.id },
      update: { ...ord, status: 'DELIVERED' },
      create: { ...ord, status: 'DELIVERED' },
    });
  }

  const orderItems = [
    {
      id: '77777777-7777-4777-8777-777777777701',
      orderId: '66666666-6666-4666-8666-666666666601',
      productId: '33333333-3333-4333-8333-333333333301',
      quantity: 1,
    },
    {
      id: '77777777-7777-4777-8777-777777777702',
      orderId: '66666666-6666-4666-8666-666666666602',
      productId: '33333333-3333-4333-8333-333333333302',
      quantity: 1,
    },
    {
      id: '77777777-7777-4777-8777-777777777703',
      orderId: '66666666-6666-4666-8666-666666666603',
      productId: '33333333-3333-4333-8333-333333333301',
      quantity: 1,
    },
  ];
  for (const item of orderItems) {
    await prisma.orderItem.upsert({
      where: { id: item.id },
      update: item,
      create: item,
    });
  }

  const policies = [
    {
      id: '88888888-8888-4888-8888-888888888801',
      productCategory: 'TABLE',
      warrantyDays: 365,
      coversMissingComponent: true,
      coversDamagedComponent: true,
      isActive: true,
      effectiveFrom: new Date('2025-01-01T00:00:00Z'),
    },
    {
      id: '88888888-8888-4888-8888-888888888802',
      productCategory: 'CHAIR',
      warrantyDays: 365,
      coversMissingComponent: true,
      coversDamagedComponent: true,
      isActive: true,
      effectiveFrom: new Date('2025-01-01T00:00:00Z'),
    },
  ];
  for (const pol of policies) {
    await prisma.warrantyPolicy.upsert({
      where: { id: pol.id },
      update: pol,
      create: pol,
    });
  }

  const slots = [
    {
      id: '99999999-9999-4999-8999-999999999901',
      serviceAreaCode: 'JKT-SOUTH',
      skillCode: 'FURNITURE_TECH',
      startsAt: new Date('2027-01-19T02:00:00Z'),
      endsAt: new Date('2027-01-19T03:00:00Z'),
      capacity: 1,
      bookedCount: 0,
    },
    {
      id: '99999999-9999-4999-8999-999999999902',
      serviceAreaCode: 'JKT-SOUTH',
      skillCode: 'FURNITURE_TECH',
      startsAt: new Date('2027-01-20T02:00:00Z'),
      endsAt: new Date('2027-01-20T03:00:00Z'),
      capacity: 1,
      bookedCount: 0,
    },
    {
      id: '99999999-9999-4999-8999-999999999903',
      serviceAreaCode: 'JKT-SOUTH',
      skillCode: 'FURNITURE_TECH',
      startsAt: new Date('2027-01-21T02:00:00Z'),
      endsAt: new Date('2027-01-21T03:00:00Z'),
      capacity: 1,
      bookedCount: 1,
    },
    {
      id: '99999999-9999-4999-8999-999999999904',
      serviceAreaCode: 'JKT-EAST',
      skillCode: 'FURNITURE_TECH',
      startsAt: new Date('2027-01-19T02:00:00Z'),
      endsAt: new Date('2027-01-19T03:00:00Z'),
      capacity: 1,
      bookedCount: 0,
    },
    {
      id: '99999999-9999-4999-8999-999999999905',
      serviceAreaCode: 'BDG',
      skillCode: 'FURNITURE_TECH',
      startsAt: new Date('2027-01-23T02:00:00Z'),
      endsAt: new Date('2027-01-23T03:00:00Z'),
      capacity: 1,
      bookedCount: 0,
    },
  ];
  for (const s of slots) {
    await prisma.serviceSlot.upsert({
      where: { id: s.id },
      update: { ...s, isActive: true },
      create: { ...s, isActive: true },
    });
  }

  console.log('Seed completed successfully.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
