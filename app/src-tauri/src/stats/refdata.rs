//! Read-only species reference data (`species_ref.sqlite`, attached as `ref`).

#[cfg(test)]
use rusqlite::Connection;

/// Fills the reference tables in `schema` (already created by
/// `catalog::create_ref_schema`) with a small fixture: five Australian
/// species, one alias and two regions.
#[cfg(test)]
pub fn create_fixture(conn: &Connection, schema: &str) {
    let s = schema;
    conn.execute_batch(&format!(
        "INSERT INTO {s}.species(class_id, en, zh, zh_tw, sci, ebird_code, pinyin) VALUES
           (101, 'Crescent Honeyeater', '月斑澳蜜鸟', '月斑澳蜜鳥', 'Phylidonyris pyrrhopterus', 'creshon1', 'yuebanaominiao'),
           (102, 'Laughing Kookaburra', '笑翠鸟', '笑翠鳥', 'Dacelo novaeguineae', 'laukoo1', 'xiaocuiniao'),
           (103, 'Sacred Kingfisher', '白眉翡翠', '白眉翡翠', 'Todiramphus sanctus', 'sackin1', 'baimeifeicui'),
           (104, 'Musk Lorikeet', '红耳绿鹦鹉', '紅耳綠鸚鵡', 'Glossopsitta concinna', 'muslor1', 'hongerlvyingwu'),
           (105, 'Crimson Rosella', '红玫瑰鹦鹉', '紅玫瑰鸚鵡', 'Platycercus elegans', 'crirose1', 'hongmeiguiyingwu');
         INSERT INTO {s}.species_alias(alias, class_id) VALUES ('kookaburra', 102);
         INSERT INTO {s}.taxon(class_id, order_sci, family_sci, family_en, family_zh, genus, genus_zh, ioc_sort) VALUES
           (101, 'PASSERIFORMES', 'Meliphagidae', 'Honeyeaters', '吸蜜鸟科', 'Phylidonyris', '澳蜜鸟属', 3000),
           (102, 'CORACIIFORMES', 'Alcedinidae', 'Kingfishers', '翠鸟科', 'Dacelo', '笑翠鸟属', 1000),
           (103, 'CORACIIFORMES', 'Alcedinidae', 'Kingfishers', '翠鸟科', 'Todiramphus', '翡翠属', 1001),
           (104, 'PSITTACIFORMES', 'Psittaculidae', 'Old World Parrots', '长尾鹦鹉科', 'Glossopsitta', '绿鹦鹉属', 2000),
           (105, 'PSITTACIFORMES', 'Psittaculidae', 'Old World Parrots', '长尾鹦鹉科', 'Platycercus', '玫瑰鹦鹉属', 2001);
         INSERT INTO {s}.rarity(class_id, iucn, gbif_rarity_100, china_protection) VALUES
           (101, 'LC', 18.9, NULL), (102, 'LC', 3.9, NULL), (104, NULL, 21.7, NULL);
         INSERT INTO {s}.region(code, parent, name_en, name_zh) VALUES
           ('AU', NULL, 'Australia', '澳大利亚'),
           ('AU-NSW', 'AU', 'New South Wales', '新南威尔士州');"
    ))
    .expect("insert ref fixture");
}
