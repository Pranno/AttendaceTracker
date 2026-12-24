package com.attendancetracker.app;

import static org.junit.Assert.assertEquals;

import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.Test;

/** "Today" is 24 December 2026. Same cases as src/logic/dateText.test.ts. */
public class EmailDatesTest {
    private static final Pattern HOLIDAY = Pattern.compile("(?i)\\b(holidays?|vacation|closed)\\b");
    private static final Pattern TASK = Pattern.compile("(?i)\\b(submission|exam)\\b");

    private static List<String> dates(String text) {
        Calendar now = Calendar.getInstance();
        now.set(2026, Calendar.DECEMBER, 24, 15, 30);
        return EmailDates.upcoming(text, now, HOLIDAY, TASK).dates;
    }

    private static void is(String text, String... expected) {
        assertEquals(text, Arrays.asList(expected), dates(text));
    }

    @Test
    public void readsEveryWayOfWritingADate() {
        for (String d : new String[]{"6 Jan", "6th January", "6th of January", "6-Jan-2027", "06/Jan/27", "6-Jan-27", "Jan 6, 2027", "January 6",
            "6 Jan, 2027", "6 Janaury", "6/1", "06.01.2027", "6-1-2027", "6 Jan 10 am", "6 Jan 10-12"}) {
            is("Submit report by " + d, "2027-01-06");
        }
    }

    @Test
    public void pastDatesAreNotDeadlines() {
        is("The DBMS exam was held on 5 Nov");
        is("Exam was held on 20/12/2026");
        is("Test is today, 24 Dec", "2026-12-24");
    }

    @Test
    public void timesUnitsAndMarksAreNotDates() {
        is("Exam 10-12 noon on units 1-5, 9.10 am, on 6 Jan", "2027-01-06");
        is("Test from 9.10 - 10.10 on 6 Jan", "2027-01-06");
        is("Submit assignment of 10 marks by 6 Jan", "2027-01-06");
        is("Submit by 31/2");
    }

    @Test
    public void allDatesOfAnEmailOnLinesThatNameATask() {
        is("Exam schedule\nDate: 25/12/2026\nDBMS exam 7 Jan\nWAD exam 5 Jan\nCN exam 9 Jan", "2027-01-05", "2027-01-07", "2027-01-09");
    }

    @Test
    public void holidaysAreNotDeadlines() {
        is("College will be closed on 25 December");
        is("Vacation ends: exam form submission by 6 Jan", "2027-01-06");
        assertEquals(Collections.emptyList(), dates("hello"));
    }

    @Test
    public void senderAddressAndWordCount() {
        assertEquals("spam@x.com", EmailDates.address("exams@college.ac.in <spam@x.com>"));
        assertEquals("a@college.ac.in", EmailDates.address("a@college.ac.in"));
        assertEquals(2, EmailDates.count(Pattern.compile("(?i)scholarship"), "Scholarship open. The scholarship is"));
    }

    /** Same cases as src/logic/timeText.test.ts. */
    @Test
    public void readsTheTime() {
        String[][] cases = {
            {"Submit by 30 Jan 5 pm", "17:00"},
            {"Submit by 30 Jan, 5.30 PM", "17:30"},
            {"Submit by 30 Jan 5:30 p.m.", "17:30"},
            {"Submit by 5pm on 30/1", "17:00"},
            {"Submit by 30 Jan 17:00", "17:00"},
            {"Submit by 30 Jan 1700 hrs", "17:00"},
            {"Submit by 30 Jan 5:00", "17:00"},
            {"Submit by 30 Jan 11:59 PM", "23:59"},
            {"Submit before midnight 30 Jan", "23:59"},
            {"Submit by 12 noon, 30 Jan", "12:00"},
            {"Submit by 30 Jan EOD", "23:59"},
            {"DBMS exam 30 Jan 10-12 noon", "10:00"},
            {"DBMS exam 30 Jan, 2-4 pm", "14:00"},
            {"DBMS exam 30 Jan 10 am to 1 pm", "10:00"},
            {"DBMS exam 30 Jan 10.30 - 11.30", "10:30"},
            {"Fee payment on 30 Jan between 10 am and 5 pm", "17:00"},
            {"Office opens 10 am, submit before 4 pm on 30 Jan", "16:00"},
            {"Exam on 30 Jan", ""},
            {"Exam on units 1-5, 30 Jan", ""},
            {"Exam on 30.01.2027", ""},
            {"Submit from 06.01 - 08.01", ""},
            {"Submit 10 copies by 30 Jan", ""},
            {"Assignment 3 and 4 by 30 Jan", ""},
        };
        for (String[] c : cases) assertEquals(c[0], c[1], EmailDates.readTime(c[0]));
    }

    @Test
    public void timeOfTheFirstDate() {
        Calendar now = Calendar.getInstance();
        now.set(2026, Calendar.DECEMBER, 24, 15, 30);
        assertEquals("10:00", EmailDates.upcoming("CN exam 9 Jan 2 pm\nDBMS exam 5 Jan\nTime: 10 am to 12 pm", now, null, null).time);
        assertEquals("", EmailDates.upcoming("DBMS exam 5 Jan\nCN exam 9 Jan 2 pm", now, null, null).time);
        // already over today
        assertEquals(Collections.emptyList(), EmailDates.upcoming("Report submission 24 Dec 9 am", now, null, null).dates);
        assertEquals("17:00", EmailDates.upcoming("Report submission 24 Dec 5 pm", now, null, null).time);
    }

    @Test
    public void aMovedDateIsLeftToTheApp() {
        Calendar now = Calendar.getInstance();
        now.set(2026, Calendar.DECEMBER, 24, 15, 30);
        assertEquals(true, EmailDates.upcoming("DBMS submission extended from 30 Jan to 5 Feb", now, null, null).moved);
        assertEquals(false, EmailDates.upcoming("DBMS submission by 30 Jan", now, null, null).moved);
    }
}
