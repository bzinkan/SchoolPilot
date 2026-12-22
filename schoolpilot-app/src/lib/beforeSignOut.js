// Work that still needs the sign-in to finish, such as telling the server a
// shared screen has stopped. Signing out waits for it, but never for long.
const LONGEST_MS = 2_000;
const tasks = new Set();

export function beforeSignOut(task) {
  tasks.add(task);
  return () => { tasks.delete(task); };
}

export async function finishBeforeSignOut() {
  if (tasks.size === 0) return;
  let timer;
  await Promise.race([
    Promise.allSettled([...tasks].map(async (task) => task())),
    new Promise((resolve) => { timer = setTimeout(resolve, LONGEST_MS); }),
  ]);
  clearTimeout(timer);
}
