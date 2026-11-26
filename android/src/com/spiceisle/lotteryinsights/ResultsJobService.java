package com.spiceisle.lotteryinsights;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Runs the background result check. Network work happens off the main thread. */
public class ResultsJobService extends JobService {
    @Override
    public boolean onStartJob(final JobParameters params) {
        new Thread(new Runnable() {
            public void run() {
                try { Alerts.check(getApplicationContext(), false); }
                finally { jobFinished(params, false); }
            }
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;   // try again later
    }
}
