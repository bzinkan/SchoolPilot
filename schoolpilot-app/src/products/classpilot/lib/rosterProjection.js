import { compareStudentsByLastName } from './studentOrder.js';

function matchesSearch(student, query) {
  return !query || [student.studentName, student.studentId, student.studentEmail, student.gradeLevel, student.classId]
    .some(value => String(value ?? '').toLowerCase().includes(query));
}

export function orderedStudents(students, query, subgroup = null, grade = '', classId = '') {
  return students.filter(student => {
    if (subgroup && !subgroup.has(student.studentId)) return false;
    if (grade && String(student.gradeLevel || '') !== grade) return false;
    if (classId && String(student.classId || '') !== classId
      && !student.classes?.some(group => String(group.id) === classId)) return false;
    return matchesSearch(student, query);
  }).sort(compareStudentsByLastName);
}

// Use immutable roster object identity. A new authorization or supervision
// record gets a new projection, even when the student's name stays the same.
const maskedRows = new WeakMap();
export function maskedStudent(student) {
  if (!maskedRows.has(student)) {
    const { studentId, studentName, supervisionState, supervisionContext } = student;
    maskedRows.set(student, { studentId, studentName, supervisionState, supervisionContext });
  }
  return maskedRows.get(student);
}

export function roomOptions(students) {
  const grades = new Set();
  const classes = new Map();
  for (const student of students) {
    if (student.gradeLevel) grades.add(String(student.gradeLevel));
    if (student.classes) {
      for (const group of student.classes) classes.set(String(group.id), group);
    } else if (student.classId) {
      classes.set(String(student.classId), { id: student.classId, name: student.className || student.classId });
    }
  }
  return {
    roomGrades: [...grades].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    roomClasses: [...classes.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))),
  };
}
