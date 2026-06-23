import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import type { UserRole } from '@/lib/supabase/types'

type CanonicalUserRole = 'admin' | 'write' | 'read'

function normalizeRole(role: UserRole | string): CanonicalUserRole | null {
  if (role === 'admin') return 'admin'
  if (role === 'write' || role === 'editor') return 'write'
  if (role === 'read' || role === 'viewer') return 'read'
  return null
}

function createAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    }
  )
}

export async function POST(request: NextRequest) {
  try {
    // Get the current user's session to verify they're an admin
    const supabaseClient = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll()
          },
          setAll() {},
        },
      }
    )

    const { data: { user: currentUser } } = await supabaseClient.auth.getUser()
    
    if (!currentUser) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
    }

    // Check if current user is admin
    const { data: currentProfile } = await supabaseClient
      .from('profiles')
      .select('role')
      .eq('id', currentUser.id)
      .single()

    if (currentProfile?.role !== 'admin') {
      return NextResponse.json({ error: 'Solo los administradores pueden crear usuarios' }, { status: 403 })
    }

    // Parse request body
    const { email, password, fullName, role } = await request.json() as {
      email: string
      password: string
      fullName: string
      role: UserRole
    }

    const normalizedEmail = email?.trim().toLowerCase()
    const normalizedFullName = fullName?.trim()
    const normalizedRole = normalizeRole(role)

    if (!normalizedEmail || !password || !normalizedFullName || !normalizedRole) {
      return NextResponse.json({ error: 'Faltan campos requeridos' }, { status: 400 })
    }

    // Create user using Supabase Admin client (requires service role key)
    const supabaseAdmin = createAdminClient()

    // Create the user
    const { data: newUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email: normalizedEmail,
      password,
      email_confirm: true, // Skip email confirmation
      app_metadata: {
        role: normalizedRole,
      },
      user_metadata: {
        full_name: normalizedFullName,
      },
    })

    if (createError) {
      console.error('Error creating user:', createError)
      return NextResponse.json({ error: createError.message }, { status: 400 })
    }

    if (!newUser.user) {
      return NextResponse.json({ error: 'Error al crear usuario' }, { status: 500 })
    }

    // Upsert guarantees the profile exists even if the auth trigger is delayed or missing.
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .upsert({
        id: newUser.user.id,
        role: normalizedRole,
        full_name: normalizedFullName,
        email: normalizedEmail,
      }, { onConflict: 'id' })
      .select('id, email, full_name, role')
      .single()

    if (profileError) {
      console.error('Error updating profile:', profileError)
      await supabaseAdmin.auth.admin.deleteUser(newUser.user.id)
      return NextResponse.json({ error: 'Usuario creado, pero no se pudo guardar su perfil/rol' }, { status: 500 })
    }

    return NextResponse.json({ 
      success: true, 
      user: { 
        id: newUser.user.id, 
        email: newUser.user.email 
      },
      profile,
    })

  } catch (error) {
    console.error('Error in create-user API:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error interno del servidor' },
      { status: 500 }
    )
  }
}
