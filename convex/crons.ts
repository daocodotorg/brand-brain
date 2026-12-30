import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'
const jobs = cronJobs()
jobs.interval('Remove expired challenges and requests', { minutes: 10 }, internal.workspace.clean)
export default jobs
