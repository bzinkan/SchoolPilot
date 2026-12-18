import { useMemo } from 'react';
import { filterAvailableRoster } from '../lib/availableStudents';
import { compareStudentsByLastName } from '../lib/studentOrder';
import { orderedStudents, roomOptions } from '../lib/rosterProjection';

const EMPTY = Object.freeze([]);

// A timer tick, image update or open dialog should not rebuild every roster.
export function useDashboardRoster({
  students, sessionFilteredStudents, claimedPickupStudents, availableRoster, studentView, selectedStudentIds,
  selectedSubgroupId, subgroupMembers, roomWorkspace, roomGradeFilter, roomClassFilter, selectionLossActive,
  availableClassFilter, availableGradeFilter, availableTestingNowMs, deferredSearchQuery,
}) {
  const normalizedSearchQuery = deferredSearchQuery.trim().toLowerCase();
  const subgroup = selectedSubgroupId ? subgroupMembers : null;
  const grade = roomWorkspace ? roomGradeFilter : '';
  const classId = roomWorkspace ? roomClassFilter : '';
  const filteredClassStudents = useMemo(
    () => orderedStudents(sessionFilteredStudents, normalizedSearchQuery, subgroup, grade, classId),
    [sessionFilteredStudents, normalizedSearchQuery, subgroup, grade, classId]);
  const filteredClaimedStudents = useMemo(
    () => orderedStudents(claimedPickupStudents, normalizedSearchQuery),
    [claimedPickupStudents, normalizedSearchQuery]);
  const availableView = useMemo(() => filterAvailableRoster(availableRoster, {
    classId: availableClassFilter, grade: availableGradeFilter, query: normalizedSearchQuery, nowMs: availableTestingNowMs,
  }, compareStudentsByLastName), [availableRoster, availableClassFilter, availableGradeFilter, normalizedSearchQuery, availableTestingNowMs]);
  const selectedAvailableStudents = useMemo(() => availableRoster.students
    .filter(student => selectedStudentIds.has(student.studentId)).sort(compareStudentsByLastName),
  [availableRoster.students, selectedStudentIds]);
  const availableShownIds = useMemo(() => new Set(availableView.students.map(student => student.studentId)), [availableView.students]);
  const hiddenAvailableSelectionCount = useMemo(() => selectedAvailableStudents
    .filter(student => !availableShownIds.has(student.studentId)).length, [selectedAvailableStudents, availableShownIds]);
  const filteredStudents = studentView === 'available' ? availableView.students
    : studentView === 'claimed' ? filteredClaimedStudents : filteredClassStudents;
  const roomRerouteStudents = useMemo(() => roomWorkspace && !selectionLossActive
    ? filteredStudents.filter(student => selectedStudentIds.size === 0 || selectedStudentIds.has(student.studentId))
    : EMPTY, [roomWorkspace, selectionLossActive, filteredStudents, selectedStudentIds]);
  const options = useMemo(() => roomOptions(roomWorkspace ? students : EMPTY), [roomWorkspace, students]);
  return {
    normalizedSearchQuery, filteredClassStudents, filteredClaimedStudents, filteredStudents, availableView,
    filteredAvailableStudents: availableView.ordinaryStudents, filteredScheduledCoverageGroups: availableView.scheduledGroups,
    selectedAvailableStudents, availableShownIds, hiddenAvailableSelectionCount, roomRerouteStudents, ...options,
  };
}
