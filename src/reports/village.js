/**
 * The people in a child's village today, by the user ID on their entries and ratings.
 *
 *   const village = await readVillage(apiClient, childId);
 *   village.get(userId)     // { name: 'Dana Cole', role: 'therapistAba' }, or undefined for someone no longer in it
 */
export async function readVillage(apiClient, childId) {
  const { members } = await apiClient.getVillageMembers(childId);
  // The parent asking is always in it, so an empty list is a failed read.
  if (!members.length) throw new Error('The child\'s village could not be read. Try again.');
  return new Map(members.map(({ userId, fullName, caregiverType }) => [userId, { name: fullName, role: caregiverType }]));
}
