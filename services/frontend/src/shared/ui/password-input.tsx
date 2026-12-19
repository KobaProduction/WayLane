import * as React from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Button } from './button'
import { Input, InputProps } from './input'

export interface PasswordInputProps extends InputProps {
  allowBrowserSave?: boolean
}

const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(({ className, type, error, isError, value, allowBrowserSave = false, ...props }, ref) => {
  const [showPassword, setShowPassword] = React.useState(false)
  const [hasValue, setHasValue] = React.useState(false)

  const togglePasswordVisibility = () => {
    setShowPassword(previous => !previous)
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setHasValue(e.target.value.length > 0)
    // Call the original onChange if it exists
    if (props.onChange) {
      props.onChange(e)
    }
  }

  return (
    <div className="relative w-full min-w-0">
      <Input
        type={showPassword ? 'text' : 'password'}
        className={cn('pr-10 rtl:pl-10 rtl:pr-3', className)}
        ref={ref}
        error={error}
        isError={isError}
        value={value}
        autoComplete={allowBrowserSave ? 'current-password' : 'off'}
        {...props}
        onChange={handleInputChange}
      />
      {(value || hasValue) && (
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          className="text-muted-foreground absolute end-0 top-0 hover:bg-transparent"
          onClick={togglePasswordVisibility}
          disabled={props.disabled}
        >
          {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          <span className="sr-only">{showPassword ? 'Hide password' : 'Show password'}</span>
        </Button>
      )}
    </div>
  )
})
PasswordInput.displayName = 'PasswordInput'

export { PasswordInput }
