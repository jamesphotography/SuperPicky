import { describe, expect, it } from "vitest";
import { buildFamilyBloom, buildTreeLayout } from "./treeLayout";
import type { FamilyNode, GenusNode, OrderNode } from "./atlasApi";

const ORDERS: OrderNode[] = [
  {
    orderSci: "CORACIIFORMES",
    orderZh: "佛法僧目",
    sortKey: 1,
    totalSpecies: 2,
    familyCount: 1,
    masteredSpecies: 1,
    recordOnlySpecies: 0,
    covers: [{ kind: "a", id: 1 }],
  },
  {
    orderSci: "PASSERIFORMES",
    orderZh: "雀形目",
    sortKey: 2,
    totalSpecies: 3,
    familyCount: 1,
    masteredSpecies: 0,
    recordOnlySpecies: 1,
    covers: [],
  },
];

const FAMILIES: FamilyNode[] = [
  {
    orderSci: "CORACIIFORMES",
    orderZh: "佛法僧目",
    familySci: "Alcedinidae",
    familyEn: "Kingfishers",
    familyZh: "翠鸟科",
    sortKey: 1,
    totalSpecies: 2,
    genusCount: 2,
    masteredSpecies: 1,
    recordOnlySpecies: 0,
    covers: [{ kind: "a", id: 1 }],
  },
  {
    orderSci: "PASSERIFORMES",
    orderZh: "雀形目",
    familySci: "Meliphagidae",
    familyEn: "Honeyeaters",
    familyZh: "吸蜜鸟科",
    sortKey: 2,
    totalSpecies: 3,
    genusCount: 1,
    masteredSpecies: 0,
    recordOnlySpecies: 1,
    covers: [],
  },
];

describe("treeLayout", () => {
  it("places all orders and families in radial and canopy modes", () => {
    for (const style of ["radial", "canopy"] as const) {
      const res = buildTreeLayout(ORDERS, FAMILIES, style, 1.6);
      expect(res.orders).toHaveLength(2);
      expect(res.families).toHaveLength(2);
      expect(res.orderBySci.get("CORACIIFORMES")?.pathFromRoot).toContain("M ");
      expect(res.familyBySci.get("Alcedinidae")?.pathFromOrder).toContain("M ");
      expect(res.bounds.maxX).toBeGreaterThan(res.bounds.minX);
    }
  });

  it("blooms genera and prioritizes lit or focused species around a family", () => {
    const res = buildTreeLayout(ORDERS, FAMILIES, "radial", 1.6);
    const fam = res.familyBySci.get("Alcedinidae")!;
    const genera: GenusNode[] = [
      {
        genus: "Dacelo",
        genusZh: "笑翠鸟属",
        sortKey: 1,
        totalSpecies: 1,
        masteredSpecies: 1,
        recordOnlySpecies: 0,
        species: [
          {
            species: {
              classId: 102,
              en: "Laughing Kookaburra",
              zh: "笑翠鸟",
              zhTw: "笑翠鳥",
              sci: "Dacelo novaeguineae",
              orderSci: "CORACIIFORMES",
              orderZh: "佛法僧目",
              familySci: "Alcedinidae",
              familyZh: "翠鸟科",
              familyEn: "Kingfishers",
              genus: "Dacelo",
              genusZh: "笑翠鸟属",
              iocSort: 1000,
              iucn: "LC",
              gbifRarity: 3.9,
              chinaProtection: null,
            },
            state: "mastered",
            artworkCount: 1,
            recordCount: 0,
            hasFlying: true,
            firstShotAt: "2026-10-26",
            cover: { kind: "a", id: 1 },
          },
        ],
      },
    ];
    const bloom = buildFamilyBloom(fam, genera, false, 102);
    expect(bloom.genera).toHaveLength(1);
    expect(bloom.species).toHaveLength(1);
    expect(bloom.species[0].pathFromGenus).toContain("M ");
  });
});
