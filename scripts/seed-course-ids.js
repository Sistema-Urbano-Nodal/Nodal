// Stable identifiers for the development course and its two editable sessions.
export const seedCourseId = '55aa013f-6b8a-4947-8ad3-f64e6229c290';
export const seedModuleIds = [
  '13798e64-77aa-49ae-b8be-06e9bd817a01',
  '31b74c93-e43c-41a6-ab12-c688d68bb103',
];

export function upgradeSeedCourseIds(db) {
  if (!db.prepare("SELECT 1 FROM pilot_courses WHERE id = 'seed-course'").get()) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('PRAGMA defer_foreign_keys = ON');
    // Installed course features can each hold references, including the automatically generated discussion.
    const references = db.prepare(`
      SELECT printf('"%w"', schema.name) AS tableName, columns.name AS columnName
      FROM sqlite_schema AS schema JOIN pragma_table_info(schema.name) AS columns
      WHERE schema.type = 'table' AND columns.name IN ('course_id', 'module_id')
    `).all();
    const renames = [
      ['pilot_courses', 'course_id', 'seed-course', seedCourseId],
      ...seedModuleIds.map((id, i) => ['course_modules', 'module_id', 'seed-module-' + (i + 1), id]),
    ];
    for (const [table, column, before, after] of renames) {
      const updated = db.prepare(`UPDATE ${table} SET id = ? WHERE id = ?`).run(after, before);
      if (!updated.changes) continue;
      for (const {tableName, columnName} of references) {
        if (columnName === column) {
          db.prepare(`UPDATE ${tableName} SET ${column} = ? WHERE ${column} = ?`).run(after, before);
        }
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
