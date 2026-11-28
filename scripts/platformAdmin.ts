import 'dotenv/config'
import { grantPlatformRole, listPlatformStaff, PlatformGrantError, revokePlatformRole } from '../server/platform/grant'

/**
 * Manage who runs the Refay Management platform. This is the ONLY way to give or take away a platform role.
 *
 *   npm run platform:grant -- you@example.com                      (platform_admin)
 *   npm run platform:grant -- you@example.com platform_support
 *   npm run platform:revoke -- you@example.com
 *   npm run platform:list
 *
 * The person must already have registered, and must set up two-step sign-in (Profile, Security) before the console lets them in.
 */
async function main() {
  const [command, email, role] = process.argv.slice(2)
  if (command === 'list') {
    const staff = await listPlatformStaff()
    if (staff.length === 0) console.log('Nobody holds a platform role yet. Run: npm run platform:grant -- you@example.com')
    for (const person of staff) console.log(`${person.platformRole?.padEnd(16)} ${person.email}  (${person.displayName})  two-step sign-in: ${person.mfaEnabled ? 'on' : 'NOT SET UP, cannot use the console yet'}`)
    return
  }
  if ((command !== 'grant' && command !== 'revoke') || !email) {
    console.error('Usage: platformAdmin <grant|revoke|list> <email> [platform_admin|platform_support]')
    process.exitCode = 1
    return
  }
  if (command === 'grant') {
    const result = await grantPlatformRole(email, role || 'platform_admin', 'Granted with the server command')
    console.log(result.changed ? `${result.email} is now ${result.platformRole}.` : `${result.email} already is ${result.platformRole}; nothing changed.`)
    if (!result.mfaEnabled) console.log('They must set up two-step sign-in (Profile, Security) before the platform console will let them in.')
  } else {
    const result = await revokePlatformRole(email, 'Revoked with the server command')
    console.log(`${result.email} no longer has a platform role.`)
  }
}

main().then(() => process.exit()).catch((error) => {
  console.error(error instanceof PlatformGrantError ? error.message : error)
  process.exit(1)
})
