'use client'

import * as React from 'react'
import { DayPicker } from 'react-day-picker/persian'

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
      dir="ltr"
      showOutsideDays={showOutsideDays}
      className={cn(
        'group/calendar bg-background p-3 [--cell-size:2rem] in-data-[slot=card-content]:bg-transparent in-data-[slot=popover-content]:bg-transparent',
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
