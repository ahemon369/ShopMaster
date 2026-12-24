'use client';

import { BUSINESS_CATEGORIES, BUSINESS_CATEGORY_CODES } from '@shopmaster/shared';
import { useMutation } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';

const registerSchema = z.object({
  shopName: z.string().min(2, 'Shop name is required'),
  businessTypeCode: z.enum(BUSINESS_CATEGORY_CODES as unknown as [string, ...string[]]),
  ownerName: z.string().min(2, 'Your name is required'),
  email: z.string().email('Enter a valid email'),
  phone: z
    .string()
    .regex(/^\+?[0-9]{10,15}$/, 'Phone must be 10-15 digits')
    .optional()
    .or(z.literal('')),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

export default function RegisterPage() {
  const router = useRouter();
  const [form, setForm] = useState({
    shopName: '',
    businessTypeCode: 'GROCERY',
    ownerName: '',
    email: '',
    phone: '',
    password: '',
  });
  const [fieldError, setFieldError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: api.register,
    onSuccess: () => router.push('/app'),
  });

  function update(key: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = registerSchema.safeParse(form);
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    setFieldError(null);
    mutation.mutate({ ...parsed.data, phone: parsed.data.phone || undefined });
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-12">
      <div className="mb-8 flex items-center gap-3">
        <Store className="h-8 w-8 text-primary" aria-hidden />
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Create your shop</h1>
          <p className="text-sm text-muted-foreground">
            Set up ShopMaster for your business in a minute
          </p>
        </div>
      </div>

      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <Label htmlFor="shopName">Shop name</Label>
          <Input
            id="shopName"
            placeholder="Rahim General Store"
            value={form.shopName}
            onChange={(e) => update('shopName', e.target.value)}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="businessTypeCode">Business category</Label>
          <select
            id="businessTypeCode"
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={form.businessTypeCode}
            onChange={(e) => update('businessTypeCode', e.target.value)}
          >
            {BUSINESS_CATEGORIES.map((category) => (
              <option key={category.code} value={category.code}>
                {category.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="ownerName">Your name</Label>
          <Input
            id="ownerName"
            autoComplete="name"
            value={form.ownerName}
            onChange={(e) => update('ownerName', e.target.value)}
            required
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              placeholder="owner@yourshop.example"
              value={form.email}
              onChange={(e) => update('email', e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="phone">Phone (optional)</Label>
            <Input
              id="phone"
              type="tel"
              autoComplete="tel"
              placeholder="+8801XXXXXXXXX"
              value={form.phone}
              onChange={(e) => update('phone', e.target.value)}
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            value={form.password}
            onChange={(e) => update('password', e.target.value)}
            required
          />
        </div>
        {(fieldError || mutation.isError) && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {fieldError ?? (mutation.error as Error).message}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={mutation.isPending}>
          {mutation.isPending ? 'Creating your shop…' : 'Create shop'}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-muted-foreground">
        Already have an account?{' '}
        <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          Login
        </Link>
      </p>
    </main>
  );
}
