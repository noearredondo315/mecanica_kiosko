import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'
import { NextRequest, NextResponse } from 'next/server'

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
        persistSession: false,
      },
    }
  )
}

export async function POST(request: NextRequest) {
  try {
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

    const { data: currentProfile, error: currentProfileError } = await supabaseClient
      .from('profiles')
      .select('role')
      .eq('id', currentUser.id)
      .single()

    if (currentProfileError || currentProfile?.role !== 'admin') {
      return NextResponse.json({ error: 'Solo los administradores pueden cambiar roles' }, { status: 403 })
    }

    const { userId, role } = await request.json() as {
      userId?: string
      role?: UserRole
    }

    const normalizedRole = role ? normalizeRole(role) : null

    if (!userId || !normalizedRole) {
      return NextResponse.json({ error: 'Usuario o rol inválido' }, { status: 400 })
    }

    if (userId === currentUser.id) {
      return NextResponse.json({ error: 'No puedes cambiar tu propio rol desde esta pantalla' }, { status: 400 })
    }

    const supabaseAdmin = createAdminClient()

    const { data: targetUser, error: targetUserError } = await supabaseAdmin.auth.admin.getUserById(userId)

    if (targetUserError || !targetUser.user) {
      return NextResponse.json({ error: 'Usuario no encontrado en Auth' }, { status: 404 })
    }

    const previousAppMetadata = targetUser.user.app_metadata ?? {}
    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('full_name')
      .eq('id', userId)
      .maybeSingle()

    const { error: metadataError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      app_metadata: {
        ...previousAppMetadata,
        role: normalizedRole,
      },
    })

    if (metadataError) {
      console.error('Error updating user app metadata:', metadataError)
      return NextResponse.json({ error: 'No se pudo actualizar metadata del usuario' }, { status: 500 })
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .upsert({
        id: userId,
        email: targetUser.user.email ?? null,
        full_name: targetUser.user.user_metadata?.full_name ?? existingProfile?.full_name ?? null,
        role: normalizedRole,
      }, { onConflict: 'id' })
      .select('id, email, full_name, role')
      .single()

    if (profileError) {
      console.error('Error updating profile role:', profileError)
      await supabaseAdmin.auth.admin.updateUserById(userId, {
        app_metadata: previousAppMetadata,
      })
      return NextResponse.json({ error: 'No se pudo guardar el rol en profiles' }, { status: 500 })
    }

    return NextResponse.json({ success: true, profile })
  } catch (error) {
    console.error('Error in update-role API:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error interno del servidor' },
      { status: 500 }
    )
  }
}
