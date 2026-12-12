import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { Department, DepartmentRequest, DepartmentResponse } from '../models/department.model';
import { ContactRequest, ContactResponse } from '../models/contact.model';

@Injectable({
  providedIn: 'root'
})
export class Contactservice {
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiBaseUrl}/Contact`;

  addDepartment(request: DepartmentRequest): Observable<DepartmentResponse> {
    return this.http.post<DepartmentResponse>(`${this.apiUrl}/department`, request);
  }
  getDepartmentBySerial(slNo: number): Observable<DepartmentResponse | any> {
    return this.http.get<DepartmentResponse | any>(`${this.apiUrl}/department/${slNo}`);
  }
  saveDepartment(payload: DepartmentRequest): Observable<Department>{
    return this.http.put<Department>(`${this.apiUrl}/department/${payload.slNo}`, payload);
  }

  getDepartmentList(): Observable<Department[]> {
    return this.http.get<Department[]>(`${this.apiUrl}/departments`);
  }

  deleteDepartments(): Observable<any> {
    return this.http.delete(`${this.apiUrl}/departments`, { responseType: 'text' as 'json' });
  }

  addContact(request: ContactRequest): Observable<ContactResponse> {
    return this.http.post<ContactResponse>(`${this.apiUrl}/contact`, request);
  }
  getContactList(): Observable<any> {
    return this.http.get(`${this.apiUrl}/contacts`);
  }
  deleteContact(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/contacts/${id}`);
  }
  updateContact(id: string, payload: ContactRequest): Observable<ContactResponse> {
    return this.http.put<ContactResponse>(`${this.apiUrl}/contacts/${encodeURIComponent(id)}`, payload);
  }

}
