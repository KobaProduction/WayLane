'use client'

import * as React from 'react'
import { DayPicker } from 'react-day-picker'

import { cn } from '@/shared/lib/utils'
import { CalendarDayButton, calendarClassNames, calendarComponents, calendarFormatters, type CalendarButtonVariant } from './calendar-chrome'

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = 'label',
  buttonVariant = 'ghost',
  formatters,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: CalendarButtonVariant
}) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn(
        'group/calendar bg-background p-3 [--cell-size:2rem] [[data-slot=card-content]_&]:bg-transparent [[data-slot=popover-content]_&]:bg-transparent',
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className,
      )}
      captionLayout={captionLayout}
      formatters={calendarFormatters(formatters)}
      classNames={calendarClassNames(classNames, buttonVariant, captionLayout)}
      components={calendarComponents(components)}
      {...props}
    />
  )
}

export { Calendar, CalendarDayButton }
